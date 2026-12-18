import { createContactReasonsView } from "../contact-reasons.tsx";
import { homeListLimit } from "../home-list-limit.ts";
import { mountAutoRefresh, readWithDeadline } from "./auto-refresh.ts";

const kinds = {
  enumeration: ["Practice registered in NPPES", "Registration date"],
  registry_update: ["Practice registration updated", "Registry update date"],
  pecos_observation: ["Medicare enrollment listed", "Publication date"],
  pecos_correction: ["Medicare enrollment evidence corrected", "Publication date"],
} as const;

type ReasonKind = keyof typeof kinds;

const sources = {
  nppes: "NPPES",
  pecos: "PECOS",
  "formation-al": "Alabama formations",
  "formation-fl": "Florida formations",
  "recorder-escambia-fl": "Escambia County recorder",
  "recorder-baldwin-al": "Baldwin County recorder",
  "recorder-other": "Other county recorders",
} as const;

type ReasonCard = {
  id: string;
  name: string;
  kind: ReasonKind;
  route: string;
  city: string;
  state: string;
  evidence_date: string;
  source: string;
  source_url: string;
  client_ids: string[];
  client_refs: string[];
};

type CoverageRow = { source: string; status: string; coverage?: string };

type OriginationPayload = {
  ok: true;
  contract: "practice-origination.v1";
  outreach_started: false;
  cards: ReasonCard[];
  coverage: CoverageRow[];
  next_cursor: string | null;
};

export type ContactReasonsClient = {
  listPracticeOrigination(args: { limit: number; before_id?: string | null; signal: AbortSignal }): Promise<unknown>;
};

export type MountContactReasonsOptions = {
  host: HTMLElement;
  window: Window;
  client: ContactReasonsClient;
  home?: boolean | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function isReasonKind(value: unknown): value is ReasonKind {
  return typeof value === "string" && Object.hasOwn(kinds, value);
}

function publicSource(row: Record<string, unknown>): boolean {
  if (typeof row.source_url !== "string" || !URL.canParse(row.source_url)) return false;
  const url = new URL(row.source_url);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (row.source === "nppes"
      ? url.hostname === "npiregistry.cms.hhs.gov" && url.pathname === `/provider-view/${String(row.npi)}`
      : row.source === "pecos" && url.hostname === "data.cms.gov")
  );
}

function parseCoverageRow(row: unknown): CoverageRow | null {
  if (!isRecord(row) || typeof row.source !== "string" || typeof row.status !== "string") return null;
  if (!Object.hasOwn(sources, row.source)) return null;
  if (!["available", "blocked", "unavailable", "uncovered"].includes(row.status)) return null;
  return {
    source: row.source,
    status: row.status,
    ...(typeof row.coverage === "string" ? { coverage: row.coverage } : {}),
  };
}

function parseReasonCard(row: unknown): ReasonCard | null {
  if (!isRecord(row)) return null;
  if (
    typeof row.id !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(row.id) ||
    typeof row.name !== "string" ||
    !isReasonKind(row.kind) ||
    typeof row.route !== "string" ||
    !["research", "relationship_follow_up", "identity_review"].includes(row.route) ||
    typeof row.evidence_date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.evidence_date) ||
    !Number.isFinite(Date.parse(row.evidence_date)) ||
    typeof row.city !== "string" ||
    typeof row.state !== "string" ||
    typeof row.source !== "string" ||
    typeof row.source_url !== "string" ||
    !Array.isArray(row.client_ids) ||
    !Array.isArray(row.client_refs)
  ) {
    return null;
  }
  const clientIds = row.client_ids.filter((id): id is string => typeof id === "string" && id.length > 0);
  const clientRefs = row.client_refs.filter((ref): ref is string => typeof ref === "string");
  if (clientIds.length !== row.client_ids.length || clientRefs.length !== row.client_refs.length) return null;
  if (row.route === "relationship_follow_up" && clientIds.length !== 1) return null;
  if (!publicSource(row)) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    route: row.route,
    city: row.city,
    state: row.state,
    evidence_date: row.evidence_date,
    source: row.source,
    source_url: row.source_url,
    client_ids: clientIds,
    client_refs: clientRefs,
  };
}

function validate(payload: unknown): OriginationPayload {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    payload.contract !== "practice-origination.v1" ||
    payload.outreach_started !== false ||
    !Array.isArray(payload.cards) ||
    !Array.isArray(payload.coverage) ||
    !(
      payload.next_cursor === null ||
      (typeof payload.next_cursor === "string" && /^[1-9][0-9]{0,18}$/.test(payload.next_cursor))
    )
  ) {
    throw new Error("Contact reasons unavailable");
  }
  const coverage: CoverageRow[] = [];
  for (const row of payload.coverage) {
    const parsed = parseCoverageRow(row);
    if (!parsed) throw new Error("Contact reasons unavailable");
    coverage.push(parsed);
  }
  const cards: ReasonCard[] = [];
  for (const row of payload.cards) {
    const parsed = parseReasonCard(row);
    if (parsed) cards.push(parsed);
  }
  return {
    ok: true,
    contract: "practice-origination.v1",
    outreach_started: false,
    cards,
    coverage,
    next_cursor: payload.next_cursor,
  };
}

function isDeniedFailure(failure: unknown): boolean {
  if (!isRecord(failure)) return false;
  const status = typeof failure.status === "number" ? failure.status : undefined;
  const code = typeof failure.code === "string" ? failure.code : undefined;
  return (
    (status !== undefined && [401, 403].includes(status)) ||
    (code !== undefined && ["not_authenticated", "forbidden"].includes(code))
  );
}

export function mountContactReasons({ host, window, client, home = false }: MountContactReasonsOptions) {
  const document = host.ownerDocument;
  let payload: OriginationPayload | null = null;
  let error = false;
  let busy = false;
  let retired = false;
  let sequence = 0;
  let visibleCount = homeListLimit(window);
  const view = createContactReasonsView(host);
  function render() {
    host.hidden = Boolean(
      home && payload && !error && !retired && !payload.cards.some((row) => row.route === "research"),
    );
    host.setAttribute("aria-busy", String(busy));
    view.render({ payload, error, busy, retired, home, visibleCount });
  }
  async function read({ signal }: { signal?: AbortSignal } = {}, more = false) {
    if (retired || busy) return;
    const ticket = ++sequence;
    busy = true;
    render();
    try {
      const beforeId = more ? payload?.next_cursor : undefined;
      const next = validate(
        await readWithDeadline(
          (currentSignal) =>
            client.listPracticeOrigination({
              limit: home ? 100 : 25,
              ...(more ? { before_id: beforeId ?? null } : {}),
              signal: currentSignal,
            }),
          { signal },
        ),
      );
      if (ticket !== sequence || retired) return;
      const priorCards = payload?.cards ?? [];
      payload = more
        ? {
            ...next,
            cards: [...priorCards, ...next.cards.filter((row) => !priorCards.some((old) => old.id === row.id))],
          }
        : next;
      error = false;
    } catch (failure) {
      if (ticket !== sequence || retired) return;
      if (isDeniedFailure(failure)) {
        retire();
        return;
      }
      error = true;
    } finally {
      if (ticket === sequence && !retired) {
        busy = false;
        render();
      }
    }
  }
  function clear() {
    sequence++;
    busy = false;
    payload = null;
    error = false;
    render();
  }
  function retire() {
    retired = true;
    clear();
  }
  const auto = mountAutoRefresh({ document, window, refresh: read, onResume: clear });
  const click = (event: Event) => {
    const target = event.target;
    const closest = (selector: string) =>
      target && "closest" in target && typeof target.closest === "function" ? target.closest(selector) : null;
    if (closest("[data-show-reasons]")) {
      visibleCount = Number.POSITIVE_INFINITY;
      render();
    }
    if (closest("[data-retry-reasons]")) void auto.refresh();
    if (closest("[data-more-reasons]")) void read({}, true);
  };
  host.addEventListener("click", click);
  window.addEventListener("doctorcre-session-invalidated", retire);
  render();
  void auto.refresh();
  return {
    refresh: () => auto.refresh(),
    dispose() {
      retired = true;
      sequence++;
      auto.dispose();
      view.dispose();
      host.removeEventListener("click", click);
      window.removeEventListener("doctorcre-session-invalidated", retire);
    },
  };
}
