import type {
  RadarFeed,
  RadarPartnerState,
  RadarStateRequest,
  RadarStateResponse,
  RadarWeeks,
} from "../../../../shared/territory-radar-wire.ts";
import {
  parseRadarFeed,
  parseRadarSnapshot,
  parseRadarStateResponse,
  parseRadarWeeks,
  type RadarSnapshotView,
} from "./model.ts";

type RadarRequest = (path: string, init: RequestInit) => Promise<Response>;
export type RadarOutcome<Data> =
  | { kind: "ok"; data: Data }
  | { kind: "unauthenticated" }
  | { kind: "not_found" }
  | { kind: "refused" }
  | { kind: "unavailable" };

const RADAR_TIMEOUT_MS = 10_000;
const RADAR_API = "/api/engine/territory-radar";

async function sessionRequest(path: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(path, init);
}

// An unreadable refusal body throws into send's catch, which reports the call as unavailable.
async function errorCode(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
}

async function send<Data>(
  request: RadarRequest,
  path: string,
  init: RequestInit,
  signal: AbortSignal,
  parse: (value: unknown) => Data | null,
): Promise<RadarOutcome<Data>> {
  try {
    const response = await request(path, {
      ...init,
      signal: AbortSignal.any([signal, AbortSignal.timeout(RADAR_TIMEOUT_MS)]),
    });
    if (response.status === 401 || response.status === 403) return { kind: "unauthenticated" };
    if (response.status === 422)
      return (await errorCode(response)) === "unauthenticated" ? { kind: "unauthenticated" } : { kind: "unavailable" };
    if (response.status === 204 || response.status === 404) return { kind: "not_found" };
    if (response.status === 400) return { kind: "refused" };
    if (!response.ok) return { kind: "unavailable" };
    const data = parse(await response.json());
    return data === null ? { kind: "unavailable" } : { kind: "ok", data };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Territory Radar's four partner endpoints, each bounded by a 10-second deadline and strict response parsing. */
export function createRadarClient(request: RadarRequest = sessionRequest) {
  return {
    snapshot(signal: AbortSignal, weekOf: string | null = null): Promise<RadarOutcome<RadarSnapshotView>> {
      const query = weekOf ? `?${new URLSearchParams({ week_of: weekOf })}` : "";
      return send(request, `${RADAR_API}/snapshot${query}`, {}, signal, parseRadarSnapshot);
    },
    weeks(signal: AbortSignal): Promise<RadarOutcome<RadarWeeks>> {
      return send(request, `${RADAR_API}/weeks`, {}, signal, parseRadarWeeks);
    },
    feed(query: URLSearchParams, signal: AbortSignal): Promise<RadarOutcome<RadarFeed>> {
      return send(request, `${RADAR_API}?${query}`, {}, signal, parseRadarFeed);
    },
    saveState(
      itemId: string,
      state: RadarPartnerState | null,
      signal: AbortSignal,
    ): Promise<RadarOutcome<RadarStateResponse>> {
      const body: RadarStateRequest = { state };
      return send(
        request,
        `${RADAR_API}/items/${encodeURIComponent(itemId)}/state`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        signal,
        (value) => {
          const saved = parseRadarStateResponse(value);
          return saved && saved.item_id.toLowerCase() === itemId.toLowerCase() ? saved : null;
        },
      );
    },
  };
}

export type RadarClient = ReturnType<typeof createRadarClient>;
