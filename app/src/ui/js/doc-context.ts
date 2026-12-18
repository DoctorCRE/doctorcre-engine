import { createDocContext, DOC_PAGES, docFocus, docPage } from "./doc-context-model.ts";

type DocContext = ReturnType<typeof createDocContext>;
// One memory-only store per document. Server-side tests/imports have no ambient
// context and leave adapters untouched. It never persists business data.
export const pageDocContext: DocContext | null =
  typeof document === "undefined" ? null : createDocContext({ page: docPage(globalThis.location), now: Date.now });

globalThis.addEventListener?.("doctorcre-session-invalidated", () => pageDocContext?.clear());

export function currentDocFocus(context: DocContext | null = pageDocContext) {
  return docFocus(context?.snapshot());
}

export function observeDocClient<T extends object>(client: T, context: DocContext | null = pageDocContext): T {
  if (!context) return client;
  const reads = new Set(Object.values(DOC_PAGES).flatMap((page): readonly string[] => page.reads));
  // eslint-disable-next-line no-restricted-syntax -- Wraps each method declared in DOC_PAGES once; asynchronous method bodies do not execute during wrapping.
  for (const method of reads) {
    const original: unknown = Reflect.get(client, method);
    if (typeof original !== "function") continue;
    Reflect.set(client, method, async function (this: unknown, ...args: unknown[]) {
      const ticket = context.begin(method, args);
      try {
        const payload: unknown = await Reflect.apply(original, this, args);
        context.finish(ticket, payload);
        return payload;
      } catch (error) {
        context.fail(ticket, error);
        throw error;
      }
    });
  }
  return client;
}

export function publishDocRead(method: string, payload: unknown, args: unknown[] = []): boolean | undefined {
  if (!pageDocContext) return;
  return pageDocContext.project(method, payload, args);
}
export function selectDocRecord(kind: string | null, id: string | null): void {
  pageDocContext?.select(kind ?? "", id);
}

export async function observeDocRead<T>(
  method: string,
  args: unknown[],
  read: () => Promise<T>,
  context: DocContext | null = pageDocContext,
): Promise<T> {
  const ticket = context?.begin(method, args);
  try {
    const result = await read();
    context?.finish(ticket, result);
    return result;
  } catch (error) {
    context?.fail(ticket, error);
    throw error;
  }
}

export function setDocFilters(filters: Record<string, unknown>): void {
  if (!pageDocContext) return;
  const current = pageDocContext.snapshot().filters;
  const next = { ...current, ...filters };
  if (JSON.stringify(current) !== JSON.stringify(next)) pageDocContext.filter(next);
}
