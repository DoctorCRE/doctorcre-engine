import type {
  CandidateBatch,
  PresentationCommand,
  PresentationDraft,
  PresentationEdit,
} from "../../../../shared/presentation-wire.ts";
import { readAppResponseJson } from "../failure-report.ts";
import { presentationDraftSchema, presentationSaveSchema } from "./schema.ts";

async function presentationFetch(path: string, options?: RequestInit) {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  return sessionFetch(path, options);
}

type Changes =
  | { command: "stageCandidates"; batch: CandidateBatch }
  | { command: "applyPresentationEdits"; operations: PresentationEdit[] };

export class PresentationRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Presentation request failed");
    this.status = status;
  }
}

export function createPresentationWorkspace(deal: string, fetchDraft: typeof presentationFetch = presentationFetch) {
  const path = `/api/engine/deals/${encodeURIComponent(deal)}/presentation`;
  const lifecycle = new AbortController();
  const subscribers = new Set<(draft: PresentationDraft) => void>();
  let current: PresentationDraft | undefined;
  let loading: Promise<PresentationDraft> | undefined;
  let saving = false;
  let pending: { intent: string; command: PresentationCommand } | undefined;

  function update(draft: PresentationDraft) {
    if (current && draft.revision < current.revision) return;
    current = draft;
    for (const notify of subscribers) notify(draft);
  }

  async function request(command?: PresentationCommand) {
    const response = await fetchDraft(path, {
      signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(10_000)]),
      ...(command && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
      }),
    });
    if (!response.ok) throw new PresentationRequestError(response.status);
    return readAppResponseJson(response, "Could not read the presentation draft.");
  }

  function load() {
    loading ??= request()
      .then((value) => {
        const draft = presentationDraftSchema.parse(value);
        update(draft);
        return draft;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  async function save(changes: Changes, expectedRevision?: number) {
    const draft = current;
    if (!draft || saving) throw new Error("Presentation is busy");
    const intent = JSON.stringify([changes, expectedRevision]);
    if (pending?.intent !== intent) {
      pending = {
        intent,
        command: { ...changes, baseRevision: expectedRevision ?? draft.revision, idempotencyKey: crypto.randomUUID() },
      };
    }
    saving = true;
    try {
      const saved = presentationSaveSchema.parse(await request(pending.command));
      pending = undefined;
      const { revision, presentation } = saved;
      update({ revision, presentation, properties: current?.properties ?? draft.properties });
      return saved;
    } catch (error) {
      if (error instanceof PresentationRequestError && error.status === 409) {
        pending = undefined;
        await load();
      }
      throw error;
    } finally {
      saving = false;
    }
  }

  return {
    deal,
    get draft() {
      return current;
    },
    load,
    stage: (batch: CandidateBatch, expectedRevision?: number) =>
      save({ command: "stageCandidates", batch }, expectedRevision),
    edit: (operations: PresentationEdit[], expectedRevision?: number) =>
      save({ command: "applyPresentationEdits", operations }, expectedRevision),
    subscribe(notify: (draft: PresentationDraft) => void) {
      subscribers.add(notify);
      if (current) notify(current);
      return () => subscribers.delete(notify);
    },
    close() {
      subscribers.clear();
      lifecycle.abort();
    },
  };
}

export type PresentationWorkspace = ReturnType<typeof createPresentationWorkspace>;
