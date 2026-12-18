import { sessionEpoch } from "../../../js/offline-tour-session.js";
import type { TourDetail } from "./planner-client.ts";

export type NoteStatus = "recording" | "local" | "empty" | "failed";
export type DayNote = {
  scope: string;
  id: string;
  tour_id: string;
  status: NoteStatus;
  storage_error?: boolean;
  audio?: Blob;
  duration_seconds?: number | undefined;
  stop_reason?: string | undefined;
  interrupted?: boolean;
  [field: string]: unknown;
};
type SavedTour = { scope: string; id: string; tour: TourDetail; updated_at: string };
type Done<T> = (value: T) => void;

// App-owned drafts only. Canonical notes and business filing belong to CARR.
export function createDayStore(indexedDB: IDBFactory | undefined, name = "doctorcre-tour-day-drafts-v1") {
  const win = globalThis.window;
  const epoch = win ? sessionEpoch(win) : null;
  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    if (!indexedDB) {
      reject(new Error("storage_unavailable"));
      return;
    }
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("notes", { keyPath: ["scope", "id"] });
      request.result.createObjectStore("tours", { keyPath: ["scope", "id"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error("storage_unavailable"));
  });
  async function transaction<T = undefined>(
    table: "notes" | "tours",
    operation: (store: IDBObjectStore, done: Done<T>) => void,
    mode: IDBTransactionMode = "readwrite",
  ): Promise<T | undefined> {
    const db = await opened;
    if (win && (epoch === null || epoch !== sessionEpoch(win))) throw new Error("session_revoked");
    return new Promise((resolve, reject) => {
      const tx = db.transaction(table, mode),
        store = tx.objectStore(table);
      let result: T | undefined;
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(new Error("storage_unavailable"));
      operation(store, (value) => {
        result = value;
      });
    });
  }
  // IndexedDB returns the rows this store wrote; the request result is untyped.
  function rowOf<T>(request: IDBRequest): T {
    return request.result;
  }
  return {
    putTour(scope: string, tour: TourDetail) {
      return transaction("tours", (store) => {
        store.put({ scope, id: tour.id, tour, updated_at: new Date().toISOString() });
      });
    },
    getTour(scope: string, id: string) {
      return transaction<SavedTour | undefined>(
        "tours",
        (store, done) => {
          const r = store.get([scope, id]);
          r.onsuccess = () => done(rowOf(r));
        },
        "readonly",
      );
    },
    put(note: DayNote) {
      return transaction("notes", (store) => {
        store.put(note);
      });
    },
    async list(scope: string, tourId?: string | null): Promise<DayNote[]> {
      const rows = await transaction<DayNote[]>(
        "notes",
        (store, done) => {
          const r = store.getAll();
          r.onsuccess = () =>
            done(
              rowOf<DayNote[]>(r).filter((n) => n.scope === scope && (tourId === undefined || n.tour_id === tourId)),
            );
        },
        "readonly",
      );
      return rows ?? [];
    },
    async patch(scope: string, id: string, changes: Partial<DayNote>) {
      return transaction<DayNote | null>("notes", (store, done) => {
        const r = store.get([scope, id]);
        r.onsuccess = () => {
          const current = rowOf<DayNote | undefined>(r);
          if (!current) {
            done(null);
            return;
          }
          const next = { ...current, ...changes };
          store.put(next);
          done(next);
        };
      });
    },
    async close() {
      (await opened).close();
    },
  };
}
export type DayStore = ReturnType<typeof createDayStore>;

export function noteState(note: Pick<DayNote, "storage_error" | "status" | "audio">): string {
  if (note.storage_error || note.status === "failed") return "Audio not saved";
  if (note.status === "recording") return "Recording";
  return note.audio?.size ? "Saved on phone · Filing unavailable" : "Audio unavailable";
}

export const PHONE_CALL_AUDIO_TOUR = "calls";

export function openPhoneCallAudio(actor: string) {
  const scope = JSON.stringify([location.origin, actor]);
  const store = createDayStore(window.indexedDB, "doctorcre-call-audio-v1");
  return {
    scope,
    store,
    list: () => store.list(scope, PHONE_CALL_AUDIO_TOUR),
  };
}
