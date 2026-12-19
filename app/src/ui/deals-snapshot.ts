// The Deals board a partner last saw, kept in session-bound tab storage so a return visit paints before the fresh read lands.
type TextStore = { read(): string; write(text: string, options?: { evictOnFailure?: boolean }): void };
export type BoardSnapshot = { actor: string; deals: unknown[] };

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

export function readBoardSnapshot(store: TextStore, actor: string): BoardSnapshot | null {
  const text = store.read();
  if (!text) return null;
  const board = parseBoard(text);
  if (isBoard(board) && board.actor === actor) return board;
  store.write("");
  return null;
}

export function saveBoardSnapshot(store: TextStore, board: unknown): void {
  if (isBoard(board)) store.write(JSON.stringify(board), { evictOnFailure: true });
  else store.write("");
}

// A board read is saved only if nothing changed the board while it was open: a write finishing or a notice moves the revision.
export function createBoardSnapshotGate() {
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
      return (target: TextStore | undefined, board: unknown) => {
        if (target && activeWrites === 0 && revision === opened) saveBoardSnapshot(target, board);
      };
    },
  };
}
