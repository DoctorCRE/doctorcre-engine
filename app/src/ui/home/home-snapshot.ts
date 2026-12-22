import type { readRankedDesk } from "./doc-work-client.ts";
import type { DashboardSnapshot } from "./inbox.tsx";

type TextStore = { read(): string; write(text: string, options?: { evictOnFailure?: boolean }): void };
export type RankedDesk = Awaited<ReturnType<typeof readRankedDesk>>;
/** The partner who saw the saved Home and the app release that drew it; a newer release may read other shapes. */
export type HomeViewer = { actor: string; release: string };
export type HomeSnapshot = { dashboard: DashboardSnapshot | undefined; desk: RankedDesk | undefined };
const HOME_SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isDashboard = (value: unknown): value is DashboardSnapshot =>
  record(value) &&
  value.grouped === true &&
  value.engine_marks === true &&
  ["items", "quiet_follow_ups", "warm_replies", "meeting_preps"].every((field) => Array.isArray(value[field]));

const isDesk = (value: unknown): value is RankedDesk =>
  record(value) &&
  typeof value.supported === "boolean" &&
  ["older", "ranked", "ready", "unavailable"].every((field) => Array.isArray(value[field]));

// A read missing a source would paint gaps, so only a whole one is kept.
const complete = {
  dashboard: (dashboard: DashboardSnapshot) => !dashboard.incomplete?.length,
  desk: (desk: RankedDesk) => desk.supported && !desk.unavailable.length,
};

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readSaved(store: TextStore, viewer: HomeViewer, now: number): HomeSnapshot | null {
  const text = store.read();
  if (!text) return null;
  const saved = parse(text);
  if (
    record(saved) &&
    saved.actor === viewer.actor &&
    saved.release === viewer.release &&
    typeof saved.saved_at === "number" &&
    saved.saved_at <= now &&
    saved.saved_at >= now - HOME_SNAPSHOT_MAX_AGE_MS &&
    (saved.dashboard === undefined || isDashboard(saved.dashboard)) &&
    (saved.desk === undefined || isDesk(saved.desk)) &&
    (saved.dashboard || saved.desk)
  )
    return { dashboard: saved.dashboard, desk: saved.desk };
  store.write("");
  return null;
}

export function readHomeSnapshot(store: TextStore, viewer: HomeViewer, now = Date.now): HomeSnapshot | null {
  return readSaved(store, viewer, now());
}

export function saveHomeSnapshot(
  store: TextStore,
  viewer: HomeViewer,
  read: { dashboard: DashboardSnapshot } | { desk: RankedDesk },
  now = Date.now,
): void {
  const saved_at = now();
  const saved = readSaved(store, viewer, saved_at) ?? { dashboard: undefined, desk: undefined };
  if ("dashboard" in read) saved.dashboard = complete.dashboard(read.dashboard) ? read.dashboard : undefined;
  else saved.desk = complete.desk(read.desk) ? read.desk : undefined;
  if (saved.dashboard || saved.desk)
    store.write(JSON.stringify({ ...viewer, ...saved, saved_at }), { evictOnFailure: true });
  else store.write("");
}

// A Home read is saved only if nothing changed Home while it was open: a save finishing or a live notice moves the revision.
export function createHomeSnapshotGate() {
  let activeWrites = 0;
  let revision = 0;
  return {
    invalidate(store?: TextStore) {
      revision++;
      store?.write("");
    },
    writeStarted(store?: TextStore) {
      activeWrites++;
      store?.write("");
    },
    writeFinished() {
      activeWrites--;
      revision++;
    },
    beginRead() {
      const opened = revision;
      return () => activeWrites === 0 && revision === opened;
    },
  };
}
