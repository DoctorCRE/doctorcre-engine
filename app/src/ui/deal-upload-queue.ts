import { type DocumentKind, documentKindFromName, revisionCandidate } from "../../../shared/document-intake.ts";

export type DealDocument = {
  id: string;
  name: string;
  kind: string | null;
  version: number;
  supersedes_id?: string | null;
  content_type?: string;
};
export type PickedFile = { file: File; folder: string };
export type UploadStep = "checking" | "uploading" | "filing";
export type UploadState =
  | { phase: "queued" }
  | { phase: "choice" }
  | { phase: "sending"; step: UploadStep }
  | { phase: "added"; documentId: string }
  | { phase: "already"; documentId: string | undefined }
  | { phase: "repeated" }
  | { phase: "failed"; message: string; final: boolean }
  | { phase: "cancelled" };
export type UploadItem = PickedFile & {
  id: string;
  kind: DocumentKind;
  replaces: string;
  key: string;
  state: UploadState;
};
export type SendOutcome =
  | { kind: "added"; documentId: string }
  | { kind: "already"; documentId: string | undefined }
  | { kind: "refused"; message: string; final: boolean; renewKey: boolean }
  | { kind: "transient"; message: string };
type UploadQueueOptions = {
  documents: DealDocument[];
  signal: AbortSignal;
  refusal(file: File): string | undefined;
  send(item: UploadItem, signal: AbortSignal, onStep: (step: UploadStep) => void): Promise<SendOutcome>;
  refreshDocuments(): Promise<DealDocument[]>;
};

const uploadLimit = 3;
export const unknownOutcome = "Could not confirm the upload. Try again.";
const resendDelays = [500, 1500];
const pendingPhases = new Set<UploadState["phase"]>(["queued", "choice", "sending"]);

export const isPending = (item: UploadItem) => pendingPhases.has(item.state.phase);
export const candidateFor = (item: Pick<UploadItem, "file" | "kind">, documents: DealDocument[]) =>
  revisionCandidate({ name: item.file.name, kind: item.kind }, documents);
const sameFile = (a: PickedFile, b: PickedFile) =>
  a.folder === b.folder &&
  a.file.name === b.file.name &&
  a.file.size === b.file.size &&
  a.file.lastModified === b.file.lastModified;

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    // eslint-disable-next-line no-restricted-syntax -- Backoff before a resend: max two waits per file, cleared on abort.
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** Files a batch at most three at a time; a file that would replace a filed version waits for the partner. */
export function createUploadQueue(options: UploadQueueOptions) {
  let snapshot: { items: UploadItem[]; documents: DealDocument[] } = { items: [], documents: options.documents };
  const listeners = new Set<() => void>();
  const running = new Map<string, AbortController>();
  let refreshing = false;
  let refreshAgain = false;

  function publish(items: UploadItem[], documents = snapshot.documents) {
    snapshot = { items, documents };
    for (const listener of listeners) listener();
  }
  const find = (id: string) => snapshot.items.find((item) => item.id === id);
  function patch(ids: Set<string>, change: (item: UploadItem) => UploadItem) {
    publish(snapshot.items.map((item) => (ids.has(item.id) ? change(item) : item)));
  }
  const set = (id: string, state: UploadState) => patch(new Set([id]), (item) => ({ ...item, state }));

  function refresh() {
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    refreshing = true;
    void reread();
  }
  // Files that land during a read ask for one more read after it, not one each.
  async function reread(): Promise<void> {
    refreshAgain = false;
    const documents = await options.refreshDocuments().catch(() => snapshot.documents);
    if (options.signal.aborted) return;
    publish(snapshot.items, documents);
    if (refreshAgain) return reread();
    refreshing = false;
  }

  async function attempt(item: UploadItem, signal: AbortSignal, tries = 0): Promise<SendOutcome> {
    const outcome = await options.send(item, signal, (step) => set(item.id, { phase: "sending", step }));
    const delay = resendDelays[tries];
    if (outcome.kind !== "transient" || delay === undefined) return outcome;
    await wait(delay, signal);
    return attempt(item, signal, tries + 1);
  }

  function settle(id: string, outcome: SendOutcome) {
    if (outcome.kind === "added") set(id, { phase: "added", documentId: outcome.documentId });
    else if (outcome.kind === "already") set(id, { phase: "already", documentId: outcome.documentId });
    else if (outcome.kind === "transient") set(id, { phase: "failed", message: outcome.message, final: false });
    else {
      const { message, final, renewKey } = outcome;
      patch(new Set([id]), (item) => ({
        ...item,
        key: renewKey ? crypto.randomUUID() : item.key,
        state: { phase: "failed", message, final },
      }));
    }
    if (outcome.kind === "added" || outcome.kind === "already") refresh();
  }

  async function run(item: UploadItem) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, options.signal]);
    running.set(item.id, controller);
    set(item.id, { phase: "sending", step: "checking" });
    try {
      settle(item.id, await attempt(item, signal));
    } catch {
      if (options.signal.aborted) return;
      if (!controller.signal.aborted) {
        set(item.id, { phase: "failed", message: unknownOutcome, final: false });
        return;
      }
      const sent = find(item.id)?.state;
      set(item.id, { phase: "cancelled" });
      // A filing already sent may have landed; the list shows whether it did.
      if (sent?.phase === "sending" && sent.step === "filing") refresh();
    } finally {
      running.delete(item.id);
      pump();
    }
  }

  function pump() {
    if (options.signal.aborted) return;
    for (const item of snapshot.items) {
      if (running.size >= uploadLimit) return;
      if (item.state.phase === "queued" && !running.has(item.id)) void run(item);
    }
  }

  function classify(item: UploadItem): UploadItem {
    return { ...item, state: candidateFor(item, snapshot.documents) ? { phase: "choice" } : { phase: "queued" } };
  }

  function cancel(id: string) {
    const controller = running.get(id);
    const phase = find(id)?.state.phase;
    if (controller) controller.abort();
    else if (phase === "queued" || phase === "choice") set(id, { phase: "cancelled" });
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,
    pending: () => snapshot.items.some(isPending),
    setDocuments(documents: DealDocument[]) {
      publish(snapshot.items, documents);
    },
    add(files: PickedFile[], kind: DocumentKind | "") {
      const added: UploadItem[] = [];
      for (const picked of files) {
        // A failed file may come back fixed, such as a cloud-only file now downloaded.
        const known = [...snapshot.items, ...added].filter(
          (item) => item.state.phase !== "cancelled" && item.state.phase !== "failed",
        );
        const refusal = options.refusal(picked.file);
        const item: UploadItem = {
          ...picked,
          id: crypto.randomUUID(),
          kind: kind || documentKindFromName(picked.file.name),
          replaces: "",
          key: crypto.randomUUID(),
          state: { phase: "queued" },
        };
        added.push(
          known.some((other) => sameFile(other, picked))
            ? { ...item, state: { phase: "repeated" } }
            : refusal
              ? { ...item, state: { phase: "failed", message: refusal, final: true } }
              : classify(item),
        );
      }
      publish([...snapshot.items, ...added]);
      pump();
    },
    setKind(id: string, kind: DocumentKind) {
      patch(new Set([id]), (item) => {
        const { phase } = item.state;
        if (item.kind === kind || running.has(id) || (phase !== "queued" && phase !== "choice")) return item;
        const changed = { ...item, kind, replaces: "", key: crypto.randomUUID() };
        // A file the partner is already deciding on waits for their answer whatever its new type.
        return phase === "choice" ? changed : classify(changed);
      });
      pump();
    },
    edit(id: string) {
      if (find(id)?.state.phase === "queued") set(id, { phase: "choice" });
    },
    /** Replace files the newest version of the same document; anything else files it as a new document. */
    choose(id: string, choice: "replace" | "new", everyConflict: boolean) {
      const ids = new Set(
        snapshot.items
          .filter((item) => item.state.phase === "choice" && (everyConflict || item.id === id))
          .map((item) => item.id),
      );
      patch(ids, (item) => {
        const replaces = choice === "replace" ? (candidateFor(item, snapshot.documents)?.id ?? "") : "";
        if (choice === "replace" && !replaces) return item;
        const key = replaces === item.replaces ? item.key : crypto.randomUUID();
        return { ...item, replaces, key, state: { phase: "queued" } };
      });
      pump();
    },
    cancel,
    cancelAll() {
      for (const item of snapshot.items) if (isPending(item)) cancel(item.id);
    },
    resend(ids: Set<string>) {
      patch(ids, (item) =>
        item.state.phase === "failed" && !item.state.final ? { ...item, state: { phase: "queued" } } : item,
      );
      pump();
    },
    clearFinished() {
      publish(snapshot.items.filter(isPending));
    },
  };
}
export type UploadQueue = ReturnType<typeof createUploadQueue>;
