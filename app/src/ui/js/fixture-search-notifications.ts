import { businessDay } from "./business-date.ts";

type FixtureNotificationDelivery = {
  state?: string;
  [field: string]: unknown;
};

export type FixtureNotification = {
  id: string;
  created_at?: string;
  read_at?: string | null;
  delivery?: FixtureNotificationDelivery[];
  [field: string]: unknown;
};

export type FixtureNotificationPreferenceSeed = {
  exists?: boolean;
  device_opt_in?: boolean;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
  timezone?: string;
  version?: number;
};

type BriefDeal = {
  id: string;
  name: string;
  owner: string | null;
  next_step: string | null;
  next_date: string | null;
};

type BriefCriticalDate = {
  id: string;
  kind: string;
  due_on: string;
};

type FixtureSearchNotificationsDeps = {
  selfActor: string;
  seedNotifications?: readonly FixtureNotification[] | undefined;
  seedNotificationPreference?: FixtureNotificationPreferenceSeed | undefined;
  seedCalendar?: { state: string; [key: string]: unknown } | undefined;
  refuse: (verb: string, code: string, extra?: Record<string, unknown>, status?: number) => never;
  refuseIfOutage: (read: string, verb: string) => void;
  nowIso: () => string;
  withIdem: <T>(key: string | null | undefined, fn: () => T) => T;
  getDeals: () => Iterable<BriefDeal>;
  getCriticalDates: (dealId: string) => readonly BriefCriticalDate[];
  getBoard: () => Promise<{ deals: unknown[]; accounts?: unknown[] }>;
  loopBoard: () => Promise<{ loops: unknown[] }>;
};

const VERSION_CONFLICT = "version_conflict";
const PREF_CLOCK = /^([01][0-9]|2[0-3]):([0-5][0-9])(?::[0-5][0-9])?$/;
const NOTIFICATION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function empty<T = unknown>(): T[] {
  return [];
}

function clampLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return 50;
  return Math.min(200, Math.max(1, value));
}

function knownTimezone(name: unknown): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: String(name) });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

function localClock(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = parts.find((part) => part.type === "hour")?.value || "00";
  const minute = parts.find((part) => part.type === "minute")?.value || "00";
  return `${hour === "24" ? "00" : hour}:${minute}`;
}

/* ------------------------------------------------ search fixtures (V5-UX-B05)
 * The synthetic twin of `find` and `find-and-catch-up`, reproducing the
 * PRODUCER'S semantics rather than a friendlier version of them:
 *
 *  - two predicates ORed, as in tools.js:2140-2144 — a case-insensitive
 *    substring (`display_name ilike '%q%'`) and a similarity stand-in;
 *  - `merged` first, then similarity descending (:2145) — the survivors-first
 *    repair from loop #132, which a fixture that sorted on similarity alone
 *    would silently undo;
 *  - the caps as numbers copied from the producer;
 *  - refusal codes exactly as captured from the live verbs.
 *
 * Every name starts with "Demo " so nothing here can be mistaken for a record.
 */
const SEARCH_CAPS = {
  parties: 10,
  organizations: 5,
  deals: 5,
  connections: 12,
  retiredRefs: 10,
  links: 20,
  candidates: 25,
};

const SEARCH_SIMILARITY_FLOOR = 0.3;

/**
 * A STAND-IN for `pg_trgm`, and named as one. It is a deterministic trigram
 * overlap ratio over lowercased names with a 0.3 floor. It is NOT similarity
 * as Postgres computes it, and this fixture does not claim to reproduce that
 * ranking — it claims only to rank deterministically so a test can assert the
 * order the page must not disturb.
 */
function trigrams(value: unknown): Set<string> {
  const padded = `  ${String(value).toLowerCase().trim()} `;
  const out = new Set<string>();
  // eslint-disable-next-line no-restricted-syntax -- Trigram construction advances 1 character and will stop at padded.length minus 2; 0 reads.
  for (let i = 0; i + 3 <= padded.length; i += 1) out.add(padded.slice(i, i + 3));
  return out;
}

function searchSimilarity(name: string, query: string): number {
  const a = trigrams(name);
  const b = trigrams(query);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const gram of b) if (a.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function searchMatches(name: string, query: string): boolean {
  const needle = String(query).toLowerCase();
  return String(name).toLowerCase().includes(needle) || searchSimilarity(name, query) >= SEARCH_SIMILARITY_FLOOR;
}

/** `kindFromRef` (tools.js:2065-2071), copied prefix for prefix. */
function searchKindFromRef(ref: unknown): string {
  const value = String(ref || "");
  if (value.startsWith("C-")) return "client";
  if (value.startsWith("L-")) return "lead";
  if (value.startsWith("V-")) return "vendor";
  if (value.startsWith("P-")) return "party";
  return "record";
}

const searchParties = [
  {
    name: "Demo Pensacola Family Dentistry",
    city: "Pensacola",
    specialty: "General dentistry",
    org_name: "Demo Gulf Coast Dental Group",
    ref: "L-901",
    kind: "lead",
    merged: false,
  },
  {
    name: "Demo Pensacola Orthopedic Partners",
    city: null,
    specialty: null,
    org_name: null,
    ref: "C-900",
    kind: "client",
    merged: false,
  },
  {
    name: "Demo Pensacola Buildout Contractors",
    city: "Pensacola",
    specialty: null,
    org_name: null,
    ref: "V-903",
    kind: "vendor",
    merged: false,
  },
  {
    name: "Demo Pensacola Referring Physician",
    city: null,
    specialty: null,
    org_name: null,
    ref: null,
    kind: "party",
    merged: false,
  },
  {
    name: "Demo Pensacola Smiles (retired alias)",
    city: null,
    specialty: null,
    org_name: null,
    ref: "L-904",
    kind: "lead",
    merged: true,
  },
];

const searchOrganizations: {
  name: string;
  live_rows: number;
  refs: (string | null)[];
  retired_aliases: number;
  retired_refs: string[];
  retired_refs_truncated: boolean;
  live_as_role: number;
  role_refs: string[];
  all_retired: boolean;
}[] = [
  {
    name: "Demo Pensacola Imaging Partners",
    live_rows: 1,
    refs: [null],
    retired_aliases: 0,
    retired_refs: [],
    retired_refs_truncated: false,
    live_as_role: 0,
    role_refs: [],
    all_retired: false,
  },
  {
    name: "Demo Example Organization 093",
    live_rows: 1,
    refs: [null],
    retired_aliases: 0,
    retired_refs: [],
    retired_refs_truncated: false,
    live_as_role: 1,
    role_refs: ["C-901"],
    all_retired: false,
  },
  {
    name: "Demo Pensacola Surgical Suites",
    live_rows: 2,
    refs: ["P-906", "P-907"],
    retired_aliases: 0,
    retired_refs: [],
    retired_refs_truncated: false,
    live_as_role: 0,
    role_refs: [],
    all_retired: false,
  },
  {
    name: "Demo Pensacola Retired Holdings",
    live_rows: 0,
    refs: [],
    retired_aliases: 3,
    retired_refs: ["P-908", "P-909", "P-910"],
    retired_refs_truncated: false,
    live_as_role: 0,
    role_refs: [],
    all_retired: true,
  },
  {
    name: "Demo Pensacola Legacy Practices",
    live_rows: 1,
    refs: ["P-911"],
    retired_aliases: 12,
    retired_refs: ["P-912", "P-913", "P-914", "P-915", "P-916", "P-917", "P-918", "P-919", "P-920", "P-921"],
    retired_refs_truncated: true,
    live_as_role: 0,
    role_refs: [],
    all_retired: false,
  },
];

const searchDeals = [
  {
    name: "Demo Pensacola distribution warehouse",
    phase: "pending",
    owner: null,
    client_ref: "C-900",
    invoiced_on: null,
    closed_on: null,
    lane: "local",
    outcome: null,
  },
  {
    name: "Demo Pensacola medical office building",
    phase: "research",
    owner: "joe",
    client_ref: null,
    invoiced_on: null,
    closed_on: null,
    lane: null,
    outcome: null,
  },
  {
    name: "Demo Pensacola medical office building",
    phase: "legal",
    owner: "dell",
    client_ref: "C-900",
    invoiced_on: "2026-10-17",
    closed_on: "2026-10-16",
    lane: "national",
    outcome: "won",
  },
];

const searchConnections = [
  {
    from_ref: "P-906",
    from_name: "Demo Pensacola Surgical Suites",
    kind: "refers_to",
    to_ref: "L-901",
    to_name: "Demo Pensacola Family Dentistry",
    note: "introduced at a demo society meeting",
  },
  {
    from_ref: null,
    from_name: "Demo Pensacola Referring Physician",
    kind: "works_with",
    to_ref: "C-900",
    to_name: "Demo Pensacola Orthopedic Partners",
    note: null,
  },
];

const searchLeadClientLinks = [
  {
    lead_ref: "L-901",
    lead_name: "Demo Pensacola Family Dentistry",
    client_ref: "C-900",
    client_name: "Demo Pensacola Orthopedic Partners",
    link_basis: "conversion",
  },
  {
    lead_ref: "C-901",
    lead_name: "Demo Example Organization 093",
    client_ref: "C-900",
    client_name: "Demo Pensacola Orthopedic Partners",
    link_basis: "same_party",
  },
  {
    lead_ref: "L-904",
    lead_name: "Demo Pensacola Smiles (retired alias)",
    client_ref: "C-900",
    client_name: "Demo Pensacola Orthopedic Partners",
    link_basis: "same_org",
  },
];

const searchDealsViaLink = [
  {
    name: "Demo Pensacola distribution warehouse",
    phase: "pending",
    owner: null,
    client_ref: "C-900",
    invoiced_on: null,
    closed_on: null,
    lane: "local",
    outcome: null,
  },
];

/**
 * The `note`, assembled from the producer's branches. The first sentence is
 * VERBATIM from a live capture; the other three are this fixture's honest
 * rendering of the same branches, and are marked as such here rather than
 * presented as captured text.
 */
function searchNote(organizations: typeof searchOrganizations, parties: typeof searchParties): string {
  const retiredOrganizations = organizations.filter((row) => row.retired_aliases > 0 || row.all_retired);
  const retiredParties = parties.filter((row) => row.merged === true);
  if (retiredOrganizations.length === 0 && retiredParties.length === 0) {
    return "No retired aliases among these matches — every ref listed is live.";
  }
  if (organizations.length > 0 && organizations.every((row) => row.all_retired)) {
    return "Every organization matched here is retired — no live ref remains behind these names.";
  }
  if (retiredOrganizations.some((row) => row.retired_refs_truncated)) {
    return "Some matches carry retired aliases, and the list of retired refs was truncated — the counts beside each name are the full ones.";
  }
  return "Some matches carry retired aliases — they are listed apart from the live refs and are never counted with them.";
}

function searchFind(query: string) {
  const parties = searchParties
    .filter((row) => searchMatches(row.name, query))
    .sort(
      (a, b) =>
        Number(a.merged) - Number(b.merged) || searchSimilarity(b.name, query) - searchSimilarity(a.name, query),
    )
    .slice(0, SEARCH_CAPS.parties)
    .map((row) => ({ ...row }));
  const organizations = searchOrganizations
    .filter((row) => searchMatches(row.name, query))
    .sort((a, b) => searchSimilarity(b.name, query) - searchSimilarity(a.name, query))
    .slice(0, SEARCH_CAPS.organizations)
    .map((row) => ({
      ...row,
      refs: [...row.refs],
      retired_refs: [...row.retired_refs].slice(0, SEARCH_CAPS.retiredRefs),
      role_refs: [...row.role_refs],
    }));
  const dealsFound = searchDeals
    .filter((row) => searchMatches(row.name, query))
    .slice(0, SEARCH_CAPS.deals)
    .map((row) => ({ ...row }));
  const names = new Set([
    ...parties.map((row) => row.name),
    ...organizations.map((row) => row.name),
    ...dealsFound.map((row) => row.name),
  ]);
  const connections = searchConnections
    .filter((row) => names.has(row.from_name) || names.has(row.to_name))
    .slice(0, SEARCH_CAPS.connections)
    .map((row) => ({ ...row }));
  const lead_client_links = searchLeadClientLinks
    .filter((row) => names.has(row.lead_name) || names.has(row.client_name))
    .slice(0, SEARCH_CAPS.links)
    .map((row) => ({ ...row }));
  const deals_via_link = (lead_client_links.length > 0 ? searchDealsViaLink : [])
    .slice(0, SEARCH_CAPS.links)
    .map((row) => ({ ...row }));
  return {
    parties,
    deals: dealsFound,
    connections,
    organizations,
    lead_client_links,
    deals_via_link,
    note: searchNote(organizations, parties),
  };
}

type SearchCandidate = { kind: string; name: string; target: string };

function partyCandidates(parties: ReturnType<typeof searchFind>["parties"]): SearchCandidate[] {
  const out: SearchCandidate[] = [];
  const seen = new Set<string>();
  for (const row of parties) {
    if (row.merged !== false || seen.has(row.name)) continue;
    seen.add(row.name);
    const kind = typeof row.ref === "string" && row.ref !== "" ? searchKindFromRef(row.ref) : "record";
    out.push({ kind, name: row.name, target: row.name });
  }
  return out;
}

function organizationCandidates(organizations: ReturnType<typeof searchFind>["organizations"]): SearchCandidate[] {
  const out: SearchCandidate[] = [];
  const seen = new Set<string>();
  for (const row of organizations) {
    if (seen.has(row.name)) continue;
    const firstRef = [...row.refs, ...row.role_refs].find(
      (ref): ref is string => typeof ref === "string" && ref !== "",
    );
    if (!firstRef) continue;
    seen.add(row.name);
    out.push({ kind: searchKindFromRef(firstRef), name: row.name, target: row.name });
  }
  return out;
}

function dealCandidates(deals: ReturnType<typeof searchFind>["deals"]): SearchCandidate[] {
  return deals
    .filter((row) => typeof row.name === "string" && row.name !== "")
    .map((row) => ({ kind: "deal", name: row.name, target: row.name }));
}

/**
 * `findCatchUpCandidates` (tools.js:2079-2111), reimplemented exactly: live
 * parties only, every non-empty string in `refs` and `role_refs`, every named
 * deal with NO deduplication, ordered by `target.localeCompare`. A client that
 * guessed at a single candidate fails against this.
 */
function searchCandidates(payload: ReturnType<typeof searchFind>): SearchCandidate[] {
  return [
    ...partyCandidates(payload.parties),
    ...organizationCandidates(payload.organizations),
    ...dealCandidates(payload.deals),
  ].sort((a, b) => a.target.localeCompare(b.target));
}

export function createFixtureSearchNotifications(deps: FixtureSearchNotificationsDeps) {
  const {
    selfActor,
    seedNotifications,
    seedNotificationPreference,
    seedCalendar,
    refuseIfOutage,
    nowIso,
    withIdem,
    getDeals,
    getCriticalDates,
    getBoard,
    loopBoard,
  } = deps;

  function refuse(verb: string, code: string, extra?: Record<string, unknown>, status?: number): never {
    return deps.refuse(verb, code, extra, status);
  }

  // B12a mirrors producer severity, delivery and relative-link fields; acknowledgement changes only read_at.
  const notifications = (seedNotifications || []).map((row) => ({
    ...row,
    delivery: (row.delivery || []).map((entry) => ({ ...entry })),
  }));

  // 0527 defaults preserve the unsaved state. Quiet hours wrap midnight; unknown IANA zones are refused.
  const preference = {
    exists: seedNotificationPreference?.exists === true,
    device_opt_in: seedNotificationPreference?.device_opt_in === true,
    quiet_hours_start: seedNotificationPreference?.quiet_hours_start ?? null,
    quiet_hours_end: seedNotificationPreference?.quiet_hours_end ?? null,
    timezone: seedNotificationPreference?.timezone || "UTC",
    version:
      typeof seedNotificationPreference?.version === "number" && Number.isInteger(seedNotificationPreference.version)
        ? seedNotificationPreference.version
        : 1,
  };

  function quietNow(): boolean {
    if (!preference.quiet_hours_start || !preference.quiet_hours_end) return false;
    const start = String(preference.quiet_hours_start).slice(0, 5);
    const end = String(preference.quiet_hours_end).slice(0, 5);
    const now = localClock(knownTimezone(preference.timezone) ? preference.timezone : "UTC");
    return start <= end ? now >= start && now < end : now >= start || now < end;
  }

  const preferencePayload = () => ({
    ok: true,
    exists: preference.exists,
    device_opt_in: preference.device_opt_in === true,
    quiet_hours_start: preference.quiet_hours_start ?? null,
    quiet_hours_end: preference.quiet_hours_end ?? null,
    timezone: preference.timezone || "UTC",
    version: preference.version,
  });

  function validatePreferenceUpdate({
    clear,
    base_version,
    quiet_hours_start,
    quiet_hours_end,
    timezone,
  }: {
    clear: boolean;
    base_version: unknown;
    quiet_hours_start: unknown;
    quiet_hours_end: unknown;
    timezone: unknown;
  }) {
    if (clear && (quiet_hours_start != null || quiet_hours_end != null)) {
      refuse("set-notification-preference", "notification_preference_quiet_hours_conflicting_request");
    }
    if (
      (quiet_hours_start != null && !PREF_CLOCK.test(String(quiet_hours_start))) ||
      (quiet_hours_end != null && !PREF_CLOCK.test(String(quiet_hours_end)))
    ) {
      refuse("set-notification-preference", "notification_preference_quiet_hours_incomplete");
    }
    if (!clear) {
      // The store coalesces each side over the row it already holds, so a
      // half pair is only incomplete when the OTHER side is still absent.
      const start = typeof quiet_hours_start === "string" ? quiet_hours_start : preference.quiet_hours_start;
      const end = typeof quiet_hours_end === "string" ? quiet_hours_end : preference.quiet_hours_end;
      if ((start == null) !== (end == null)) {
        refuse("set-notification-preference", "notification_preference_quiet_hours_incomplete");
      }
    }
    if (timezone != null && (typeof timezone !== "string" || !knownTimezone(timezone))) {
      refuse("set-notification-preference", "notification_preference_timezone_unknown", { timezone });
    }
    if (!Number.isInteger(base_version) || base_version !== preference.version) {
      refuse("set-notification-preference", VERSION_CONFLICT, { current_version: preference.version });
    }
  }

  function applyPreferenceUpdate({
    clear,
    device_opt_in,
    quiet_hours_start,
    quiet_hours_end,
    timezone,
  }: {
    clear: boolean;
    device_opt_in: unknown;
    quiet_hours_start: unknown;
    quiet_hours_end: unknown;
    timezone: unknown;
  }) {
    if (typeof device_opt_in === "boolean") preference.device_opt_in = device_opt_in;
    if (clear) {
      preference.quiet_hours_start = null;
      preference.quiet_hours_end = null;
    } else {
      if (quiet_hours_start != null) preference.quiet_hours_start = String(quiet_hours_start);
      if (quiet_hours_end != null) preference.quiet_hours_end = String(quiet_hours_end);
    }
    if (timezone != null) preference.timezone = String(timezone);
    preference.exists = true;
    preference.version += 1;
  }

  function briefTodayItems(limit = 50) {
    const today = businessDay(new Date(nowIso()));
    const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
    const items: {
      item_kind: string;
      id: string;
      subject_type: string;
      subject_id: string;
      owner: string | null;
      owner_partner: string | null;
      what: string;
      due_on: string;
      subject_name: string;
      subject_ref: null;
      business_days_overdue: null;
    }[] = [];
    for (const deal of getDeals()) {
      const day = typeof deal.next_date === "string" ? deal.next_date.slice(0, 10) : null;
      if (deal.next_step && day) {
        items.push({
          item_kind: "next_action",
          id: `a-${deal.id}`,
          subject_type: "deal",
          subject_id: deal.id,
          owner: deal.owner,
          owner_partner: deal.owner === "joe" || deal.owner === "dell" ? deal.owner : null,
          what: deal.next_step,
          due_on: day,
          subject_name: deal.name,
          subject_ref: null,
          business_days_overdue: null,
        });
      }
      for (const entry of getCriticalDates(deal.id)) {
        if (entry.due_on > horizon) continue;
        items.push({
          item_kind: "critical_date",
          id: entry.id,
          subject_type: "deal",
          subject_id: deal.id,
          owner: null,
          owner_partner: null,
          what: entry.kind,
          due_on: entry.due_on,
          subject_name: deal.name,
          subject_ref: null,
          business_days_overdue: null,
        });
      }
    }
    items.sort((a, b) => a.due_on.localeCompare(b.due_on));
    return items.slice(0, limit);
  }

  async function notificationFeed({ after = null, limit = 50 }: { after?: string | null; limit?: number } = {}) {
    refuseIfOutage("notifications", "notification-feed");
    const capped = clampLimit(limit);
    const rows = notifications
      .filter((row) => (after ? String(row.created_at) > String(after) : true))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, capped);
    // quiet_now and quiet_suppressed are output-only; suppression includes quiet hours OR a recorded push.
    const quiet = quietNow();
    return {
      ok: true,
      unread_count: notifications.filter((row) => !row.read_at).length,
      quiet_now: quiet,
      notifications: rows.map((row) => ({
        ...row,
        delivery: row.delivery.map((entry) => ({ ...entry })),
        quiet_suppressed: quiet || row.delivery.some((entry) => entry.state === "suppressed_quiet_hours"),
      })),
    };
  }

  return {
    async morningBrief() {
      function section<T>(items: T[]) {
        return { state: items.length ? "ready" : "empty", items };
      }
      const board = await getBoard();
      const sections: Record<
        string,
        { state: string; items?: unknown[]; accounts?: unknown[]; providers?: unknown[]; [key: string]: unknown }
      > = {
        ...(seedCalendar ? { calendar: seedCalendar } : {}),
        ...(selfActor === "joe" ? { needs_joe: section([]) } : {}),
        claim_card: section([]),
        renewals: section([]),
        assurance_cadence: section([]),
        costs: { ...section([]), providers: [] },
        today: section(briefTodayItems()),
        deals: {
          state: board.deals.length || board.accounts?.length ? "ready" : "empty",
          items: board.deals,
          accounts: board.accounts || [],
        },
        loops: section((await loopBoard()).loops),
      };
      return {
        state: "ready",
        sponsor: selfActor,
        sections,
        coverage: {
          schema: "morning-brief-coverage.v1",
          count_scope: "returned_rows_only",
          required_sections: Object.entries(sections).map(([key, value]) => ({
            key,
            path: `/sections/${key}`,
            state: value.state,
            counts: Object.fromEntries(
              (["items", "accounts", "providers"] as const).flatMap((name): [string, number][] => {
                const list = value[name];
                return Array.isArray(list) ? [[name, list.length]] : [];
              }),
            ),
            incomplete_sources: empty(),
          })),
        },
      };
    },

    async updatesCount() {
      const feed = await notificationFeed({ limit: 1 });
      return { unread_count: feed.unread_count };
    },

    notificationFeed,

    async notificationPreferences() {
      refuseIfOutage("notifications", "read-notification-preferences");
      return { ...preferencePayload(), quiet_now: quietNow() };
    },

    // Apply 0527 refusals in order before mutation, then compare-and-swap with current_version on conflict.
    async setNotificationPreference({
      idempotency_key,
      base_version,
      device_opt_in,
      quiet_hours_start,
      quiet_hours_end,
      timezone,
      clear_quiet_hours,
    }: {
      idempotency_key?: unknown;
      base_version?: unknown;
      device_opt_in?: unknown;
      quiet_hours_start?: unknown;
      quiet_hours_end?: unknown;
      timezone?: unknown;
      clear_quiet_hours?: unknown;
    }) {
      refuseIfOutage("notifications", "set-notification-preference");
      const key = typeof idempotency_key === "string" ? idempotency_key : "";
      const clear = clear_quiet_hours === true;
      return withIdem(key, () => {
        validatePreferenceUpdate({ clear, base_version, quiet_hours_start, quiet_hours_end, timezone });
        applyPreferenceUpdate({ clear, device_opt_in, quiet_hours_start, quiet_hours_end, timezone });
        return { ...preferencePayload(), deduplicated: false };
      });
    },

    // Malformed and foreign IDs both refuse notification_not_found. Repeated ack retains the first read_at.
    async acknowledgeNotification({
      idempotency_key,
      notification_id,
    }: {
      idempotency_key: string;
      notification_id?: string | null;
    }) {
      return withIdem(idempotency_key, () => {
        const id = String(notification_id || "");
        const row = NOTIFICATION_UUID.test(id) ? notifications.find((candidate) => candidate.id === id) : null;
        if (!row) refuse("acknowledge-notification", "notification_not_found", { notification_id });
        if (row.read_at) return { ok: true, notification_id: row.id, read_at: row.read_at, deduplicated: true };
        row.read_at = nowIso();
        return { ok: true, notification_id: row.id, read_at: row.read_at, deduplicated: false };
      });
    },

    // Match closed find/find-and-catch-up schemas. No matches return 200 with six empty arrays and a note.
    async find(args: Record<string, unknown> = {}, _options?: { signal?: AbortSignal; searchRecords?: boolean }) {
      refuseIfOutage("search", "find");
      const keys = Object.keys(args || {});
      const extra = keys.filter((key) => key !== "query");
      if (extra.length > 0) refuse("find", "unregistered_operation_fields", { operation: "find", fields: extra });
      if (!("query" in (args || {})) || args.query === undefined || args.query === null || args.query === "") {
        refuse("find", "missing_required", { missing: ["query"], hint: 'this verb requires "query"' });
      }
      return searchFind(String(args.query));
    },

    async findAndCatchUp(args: Record<string, unknown> = {}) {
      refuseIfOutage("search", "find-and-catch-up");
      const keys = Object.keys(args || {});
      const extra = keys.filter((key) => key !== "query" && key !== "limit" && key !== "ref");
      if (extra.length > 0) {
        refuse("find-and-catch-up", "unregistered_operation_fields", { operation: "find-and-catch-up", fields: extra });
      }
      const limit = args.limit === undefined ? 20 : args.limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        refuse("find-and-catch-up", "invalid_limit", { hint: "limit must be an integer from 1 to 50" });
      }
      const query = typeof args.query === "string" ? args.query : "";
      if (query.trim() === "" || query.length > 200) {
        refuse("find-and-catch-up", "invalid_query", {
          hint: "query must be a nonempty string of at most 200 characters",
        });
      }
      const payload = searchFind(query);
      const candidates = searchCandidates(payload);
      if (candidates.length === 0) {
        const retired =
          payload.parties.filter((row) => row.merged === true).length +
          payload.organizations.filter((row) => row.all_retired).length;
        return {
          state: "not_found",
          query,
          candidates: [],
          retired_matches: retired,
          hint: retired > 0 ? "Only previous names matched." : "No current match.",
        };
      }
      if (candidates.length === 1 || candidates.some((candidate) => candidate.target === args.ref)) {
        const match = candidates.find((candidate) => candidate.target === args.ref) ?? candidates[0];
        if (!match) throw new Error("Expected at least one candidate");
        return {
          state: "completed",
          query,
          match: { kind: match.kind, name: match.name, target: match.target },
          catch_up: {
            subject: { type: match.kind, id: `demo-${match.kind}-catch-up` },
            timeline: [
              {
                entry_kind: "event",
                occurred_at: "2026-08-19T12:51:04.522Z",
                actor: "hermes-pilot",
                verb: "record-finding",
                summary: "verified",
                detail: null,
                owed: null,
              },
            ],
          },
        };
      }
      const shown = candidates.slice(0, Math.min(limit, SEARCH_CAPS.candidates));
      return {
        state: "needs_disambiguation",
        query,
        candidate_count: candidates.length,
        candidates: shown.map((row) => ({ kind: row.kind, name: row.name, target: row.target })),
        candidates_truncated: shown.length < candidates.length,
        hint: "Choose one exact target and call catch-me-up; this verb never guesses.",
      };
    },
  };
}
