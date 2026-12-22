type TextStore = { read(): string; write(text: string, options?: { evictOnFailure?: boolean }): void };
export type BoardSnapshot = { actor: string; deals: unknown[] };
type BoardViewer = { actor: string; release: string };
const DEALS_SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function parseBoard(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isBoard = (value: unknown): value is BoardSnapshot =>
  typeof value === "object" &&
  value !== null &&
  "actor" in value &&
  typeof value.actor === "string" &&
  "deals" in value &&
  Array.isArray(value.deals);

export function readBoardSnapshot(store: TextStore, viewer: BoardViewer, now = Date.now): BoardSnapshot | null {
  const text = store.read();
  if (!text) return null;
  const board = parseBoard(text);
  const time = now();
  if (
    isBoard(board) &&
    board.actor === viewer.actor &&
    "release" in board &&
    board.release === viewer.release &&
    "saved_at" in board &&
    typeof board.saved_at === "number" &&
    board.saved_at <= time &&
    board.saved_at >= time - DEALS_SNAPSHOT_MAX_AGE_MS
  )
    return board;
  store.write("");
  return null;
}

export function saveBoardSnapshot(store: TextStore, viewer: BoardViewer, board: unknown, now = Date.now): void {
  if (isBoard(board) && board.actor === viewer.actor)
    store.write(JSON.stringify({ ...board, ...viewer, saved_at: now() }), { evictOnFailure: true });
  else store.write("");
}

// A board read is saved only if nothing changed the board while it was open: a write finishing or a notice moves the revision.
export function createBoardSnapshotGate(now = Date.now) {
  let activeWrites = 0;
  let revision = 0;
  const invalidate = (store?: TextStore) => {
    revision++;
    store?.write("");
  };
  return {
    invalidate,
    writeStarted(store?: TextStore) {
      activeWrites++;
      store?.write("");
    },
    writeFinished() {
      activeWrites--;
      revision++;
    },
    // The page's first read opened before this gate existed, so any revision at all postdates it.
    beginRead({ preloaded = false, store }: { preloaded?: boolean; store?: TextStore | undefined }) {
      if (!preloaded) invalidate(store);
      const opened = preloaded ? 0 : revision;
      return (target: TextStore | undefined, viewer: BoardViewer, board: unknown) => {
        if (target && activeWrites === 0 && revision === opened) saveBoardSnapshot(target, viewer, board, now);
      };
    },
  };
}
