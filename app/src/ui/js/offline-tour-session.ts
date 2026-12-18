const key = "doctorcre-tour-day-session-v1";
export const TOUR_DRAFT_KEYS = {
  route: "doctorcre-tour-pending-v1",
  other: "doctorcre-tour-other-writes-v1",
} as const;
const tourRecoveryKeys: readonly string[] = [key, ...Object.values(TOUR_DRAFT_KEYS)];

type TourWindow = Window & Pick<typeof globalThis, "Event">;
export type TourDayBinding = { tourId: string; scope: string; userRef: string };
type SavedBinding = Record<string, unknown>;

const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

export function warnPrivateStorage(error: unknown, message: string): void {
  if (errorName(error) !== "SecurityError") console.warn(message);
}

function savedBinding(window: Window): SavedBinding | null {
  const saved: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
  return typeof saved === "object" && saved !== null ? { ...saved } : null;
}

function retireDayBinding(window: Window) {
  try {
    const saved = savedBinding(window);
    if (saved?.epoch != null) window.sessionStorage.setItem(key, JSON.stringify({ ...saved, epoch: null }));
  } catch (error) {
    warnPrivateStorage(error, "Could not retire the offline tour binding.");
  }
}
export function hasTourDrafts(window: Window): boolean {
  try {
    return tourRecoveryKeys.some((name) => window.sessionStorage.getItem(name) !== null);
  } catch (error) {
    warnPrivateStorage(error, "Could not check for offline tour drafts.");
    return false;
  }
}
export function legacyTourDraftScope(window: Window, actor: string | null | undefined): string | null {
  try {
    const saved = savedBinding(window);
    const scope = saved?.scope;
    return actor && saved?.userRef === actor && typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope)
      ? scope
      : null;
  } catch (error) {
    warnPrivateStorage(error, "Could not read the legacy offline tour binding.");
    return null;
  }
}
export const SESSION_EPOCH_KEY = "doctorcre-session-epoch-v1";
// Old cached pages treat the original epoch as an instruction to erase drafts.
export const TOUR_SIGN_IN_EPOCH_KEY = "doctorcre-tour-sign-in-epoch-v1";
export function sessionEpoch(window: Window): string | null {
  try {
    const epoch = window.localStorage.getItem(SESSION_EPOCH_KEY) || "initial";
    const tourSignIn = window.localStorage.getItem(TOUR_SIGN_IN_EPOCH_KEY);
    return tourSignIn ? `${epoch}:${tourSignIn}` : epoch;
  } catch (error) {
    warnPrivateStorage(error, "Could not read the offline tour session epoch.");
    return null;
  }
}

const keepsKey = (name: "localStorage" | "sessionStorage", storageKey: string) =>
  !/^doctorcre[.:-]/.test(storageKey) ||
  storageKey === SESSION_EPOCH_KEY ||
  storageKey === TOUR_SIGN_IN_EPOCH_KEY ||
  storageKey === "doctorcre.visual-preferences" ||
  (name === "sessionStorage" && tourRecoveryKeys.includes(storageKey));

function clearStorage(window: Window, name: "localStorage" | "sessionStorage") {
  try {
    const storage = window[name];
    // eslint-disable-next-line no-restricted-syntax -- Revocation visits each storage key once in descending order; deletion cannot extend the finite scan.
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i);
      if (k !== null && !keepsKey(name, k)) storage.removeItem(k);
    }
  } catch (error) {
    warnPrivateStorage(error, "Could not clear private browser storage.");
  }
}

function clearTourDrafts(indexedDB: IDBFactory) {
  return new Promise<void>((resolve) => {
    const request = indexedDB.open("doctorcre-tour-day-drafts-v1", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("notes", { keyPath: ["scope", "id"] });
      request.result.createObjectStore("tours", { keyPath: ["scope", "id"] });
    };
    request.onerror = request.onblocked = () => resolve();
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("tours", "readwrite");
      tx.objectStore("tours").clear();
      tx.oncomplete =
        tx.onerror =
        tx.onabort =
          () => {
            db.close();
            resolve();
          };
    };
  });
}

export async function clearPrivateStorage(window: Window, { shared = true } = {}): Promise<void> {
  retireDayBinding(window);
  for (const name of shared ? (["localStorage", "sessionStorage"] as const) : (["sessionStorage"] as const))
    clearStorage(window, name);
  if (!shared) return;
  const tasks: Promise<unknown>[] = [];
  const caches = window.caches;
  if (caches) tasks.push(caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name)))));
  if (window.indexedDB) tasks.push(clearTourDrafts(window.indexedDB));
  window.navigator?.serviceWorker?.controller?.postMessage({ type: "doctorcre-session-revoked" });
  await Promise.allSettled(tasks);
}

function readBinding(window: Window, tourId: string): (TourDayBinding & { epoch: string }) | null {
  try {
    const saved = savedBinding(window);
    const epoch = sessionEpoch(window);
    if (!saved || epoch === null || saved.epoch !== epoch || saved.tourId !== tourId) return null;
    const { scope, userRef } = saved;
    return typeof scope === "string" && scope && typeof userRef === "string"
      ? { ...saved, epoch, tourId, scope, userRef }
      : null;
  } catch (error) {
    warnPrivateStorage(error, "Could not read the offline tour binding.");
    return null;
  }
}

export function offlineTourSession(window: TourWindow) {
  return {
    retireBinding: () => retireDayBinding(window),
    save(binding: TourDayBinding) {
      const epoch = sessionEpoch(window);
      if (epoch === null) return;
      window.sessionStorage.setItem(key, JSON.stringify({ ...binding, epoch }));
    },
    read: (tourId: string) => readBinding(window, tourId),
    async revoke({ expectedEpoch }: { expectedEpoch?: string | null | undefined } = {}) {
      const shared = expectedEpoch === undefined || expectedEpoch === sessionEpoch(window);
      if (shared) {
        try {
          window.localStorage.setItem(TOUR_SIGN_IN_EPOCH_KEY, window.crypto.randomUUID());
        } catch (error) {
          warnPrivateStorage(error, "Could not update the offline tour sign-in epoch.");
        }
      }
      window.dispatchEvent(new window.Event("doctorcre-offline-session-revoked"));
      await clearPrivateStorage(window, { shared });
    },
  };
}
