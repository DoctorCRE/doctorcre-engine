import type { z } from "zod";
import type { DocTemplateReview } from "../../../shared/doc.ts";
import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";
import type { TextDraft } from "./home/draft-edits.ts";

export const docApi = "/api/engine/doc";
export const docSignIn = "Sign in again to open your chats.";
export type DraftField =
  | "doc-question"
  | "doc-proposal"
  | "doc-second-opinion"
  | "doc-email-action"
  | "doc-child-retry";

type Session = {
  verify(options: { fresh: boolean; waitForBudget?: boolean }): Promise<{ actor: { slug: string } }>;
  fetch(
    path: string,
    init: RequestInit & { signal: AbortSignal },
    options: { boundRead: boolean; waitForBudget: boolean },
  ): Promise<Response>;
};

export function sessionModule(): Promise<{
  privateSession(): Session | null;
  privateTextDraft(window: Window, actor: string, field: DraftField, id: string | null): TextDraft;
  sessionFetch(path: string, init: RequestInit, options?: { recheckForbidden?: boolean }): Promise<Response>;
}> {
  return import(new URL("./ui-private-session.generated.js", import.meta.url).href);
}

type LoadSession = () => Promise<{ privateSession(): Session | null }>;

function requireSession({ privateSession }: Awaited<ReturnType<LoadSession>>): Session {
  const session = privateSession();
  if (!session) throw Error(docSignIn);
  return session;
}

const BFCACHE_RELOAD_KEY = "doctorcre:doc-chat:bfcache-reload";

const sessionStorage = () => window.sessionStorage;

type ReloadStorage = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readBfcacheReload(
  getStorage: ReloadStorage = sessionStorage,
  isBackForward = backForwardNavigation,
): boolean {
  try {
    if (getStorage().getItem(BFCACHE_RELOAD_KEY) === "1") return true;
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not read Ask Doc reload state.", error);
  }
  return isBackForward();
}

function backForwardNavigation(): boolean {
  const entry = performance.getEntriesByType("navigation")[0];
  return entry instanceof PerformanceNavigationTiming && entry.type === "back_forward";
}

export function writeBfcacheReload(required: boolean, getStorage: ReloadStorage = sessionStorage): void {
  try {
    if (required) getStorage().setItem(BFCACHE_RELOAD_KEY, "1");
    else getStorage().removeItem(BFCACHE_RELOAD_KEY);
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not save Ask Doc reload state.", error);
  }
}

export async function verifyBfcacheSession(
  required: { current: boolean },
  retired: { current: boolean },
  loadSession: LoadSession = sessionModule,
  getStorage: ReloadStorage = sessionStorage,
): Promise<boolean> {
  if (!required.current) return true;
  const session = requireSession(await loadSession());
  // Consume any page-embedded session first so fresh verification always reaches /auth/session.
  await session.verify({ fresh: false });
  await session.verify({ fresh: true });
  if (retired.current) return false;
  required.current = false;
  writeBfcacheReload(false, getStorage);
  return true;
}

export function createDocChatRequests<
  Chat extends { id: string },
  FiledText extends { document_id: string; extraction_id: string | null },
>(
  {
    chatReadPath,
    conversationList,
    ConversationUnavailable,
    displayedFiledText,
    DocRequestFailed,
    InvalidDocResponse,
    reportDocReadFailure,
    templateReview,
  }: {
    chatReadPath(id: string): string;
    conversationList: z.ZodType<{ conversations: Chat[] }>;
    ConversationUnavailable: new () => Error;
    displayedFiledText: z.ZodType<FiledText>;
    DocRequestFailed: new (status: number, payload: unknown, retryAfter: string) => Error;
    InvalidDocResponse: new (message: string) => Error;
    reportDocReadFailure(operation: string, error: unknown, signal?: AbortSignal): void;
    templateReview: z.ZodType<DocTemplateReview>;
  },
  loadSession: LoadSession = sessionModule,
) {
  async function docFetch<T>(
    path: string,
    schema: z.ZodType<T>,
    { body, signal, boundRead = false }: { body?: object; signal?: AbortSignal; boundRead?: boolean } = {},
  ): Promise<T> {
    const session = requireSession(await loadSession());
    signal?.throwIfAborted();
    const waitForBudget = Boolean(body);
    const timeout = AbortSignal.timeout(12000);
    const response = await session.fetch(
      path.startsWith("/api/engine/") ? path : docApi + path,
      {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...(body && {
          method: "POST",
          ...(body instanceof FormData
            ? { headers: { "x-requested-with": "XMLHttpRequest" }, body }
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        }),
      },
      { boundRead, waitForBudget },
    );
    signal?.throwIfAborted();
    const unavailable = response.status === 404 && path.startsWith("/conversations/");
    if (unavailable) await session.verify({ fresh: true, waitForBudget });
    signal?.throwIfAborted();
    if (unavailable) throw new ConversationUnavailable();
    if (!response.ok) {
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      throw new DocRequestFailed(response.status, payload, response.headers.get("retry-after") ?? "");
    }
    const result = schema.safeParse(await response.json());
    if (!result.success) throw new InvalidDocResponse("Invalid Doc response");
    return result.data;
  }

  /** The open chat's row when the first page leaves it out (archived, older, or found by search), for its read state. */
  async function openedChat(chatId: string, listed: readonly Chat[]) {
    if (listed.some((chat) => chat.id === chatId)) return [];
    try {
      return (await docFetch(chatReadPath(chatId), conversationList)).conversations;
    } catch (error) {
      reportDocReadFailure("read open chat", error);
      return [];
    }
  }

  async function loadTemplateReview(dealId: string, signal: AbortSignal) {
    try {
      return await docFetch(`/workflows/prerequisites?deal_id=${dealId}`, templateReview, { signal, boundRead: true });
    } catch (error) {
      reportDocReadFailure("read template requirements", error, signal);
      return null;
    }
  }

  async function documentRequest(path: string, init: RequestInit) {
    const session = requireSession(await loadSession());
    const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(init.signal ? [init.signal] : [])]);
    return session.fetch(path, { ...init, signal }, { boundRead: false, waitForBudget: true });
  }

  async function readFiledText(
    record: { kind: "deal" | "lead"; id: string },
    documentId: string,
    signal: AbortSignal,
    extractionId?: string,
  ) {
    const query = extractionId ? { extraction_id: extractionId } : { include_extraction: "true" };
    const path = `/api/engine/${record.kind}s/${record.id}/documents/${documentId}/text`;
    const response = await documentRequest(`${path}?${new URLSearchParams(query)}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok) throw Error("Document text could not be read");
    const text = displayedFiledText.parse(await response.json());
    if (text.document_id !== documentId || (extractionId && text.extraction_id !== extractionId))
      throw Error("Document text does not match the filed version");
    return text;
  }

  return { docFetch, openedChat, loadTemplateReview, documentRequest, readFiledText };
}
