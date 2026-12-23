import { z } from "zod";
import { centralToday } from "./central-time.ts";
import { tourAskContext, tourStopLabels } from "./deal-overview-side.ts";
import { prefillQuestionFromHash } from "./doc-chat-composer.ts";
import {
  type Ask,
  dealFollowUp,
  dealRef,
  docDealSkill,
  docRefusal,
  draftRequest,
  emailFiling,
  emailQuoteAsk,
  emailReply,
  linkedRecordRef,
  recordRef,
  storedOpinionKeys,
  type vendorOutreach,
} from "./doc-chat-schemas.ts";
import { type DocPanel, docReturnDestination } from "./doc-companion.ts";
import { DocRequestFailed } from "./doc-email-card.tsx";

export type AskAttempt = { ask: Ask; files?: readonly File[] };

export type TextDraft = { read(): string; write(text: string): void };

export function readOpinionKeys(storage: TextDraft | undefined): Record<string, string> {
  const text = storage?.read();
  if (!text) return {};
  try {
    return storedOpinionKeys.safeParse(JSON.parse(text)).data ?? {};
  } catch {
    return {};
  }
}

export const questionLimit = 4000;
export const questionFileTypes = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const questionFileSizeMessage = "Choose files that total 5 MB or less.";
export const validQuestion = (question: string, length = [...question].length) =>
  question.trim().length > 0 && length <= questionLimit && !question.includes("\0");
export const questionCountFrom = 3500;
const allowedEmailQuoteRoutes = new Map<string, string>([
  ["/", "/"],
  ["/deals", "/deals"],
  ["/leads", "/leads"],
  ["/clients", "/clients"],
  ["/vendors", "/vendors"],
  ["/updates", "/updates"],
  ["/calendar", "/calendar"],
  ["/doc-chats", "/doc-chats"],
]);

export function safeEmailQuoteHref(raw: string | null | undefined, origin = location.origin): string | null {
  if (!raw?.startsWith("/") || raw.startsWith("//") || /[\\\s]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  const query = new URLSearchParams(parsed.search).toString();
  const suffix = query ? `?${query}` : "";
  const canonical = allowedEmailQuoteRoutes.get(parsed.pathname);
  if (canonical) return `${canonical}${suffix}`;
  const cardMatch = /^\/inbox\/card\/([A-Za-z0-9:._%-]+)$/.exec(parsed.pathname);
  if (cardMatch?.[1]) return `/inbox/card/${cardMatch[1]}${suffix}`;
  return null;
}

export function readDocLaunch(location: URL) {
  const params = location.searchParams;
  const legacyPath = /^\/doc\/conversations\/([^/]+)\/turns\/([^/]+)$/.exec(location.pathname);
  const legacyLink = params.has("id") || Boolean(legacyPath);
  const initialShare = params.get("share");
  const initialId = initialShare === null ? (legacyPath?.[1] ?? params.get("id") ?? params.get("chat")) : null;
  const initialJob =
    initialShare === null ? z.guid().safeParse(params.get("child_job") ?? params.get("job")).data : undefined;
  const initialTurn = initialId ? z.guid().safeParse(params.get("turn")).data : undefined;
  const initialQuestion = initialId ? z.guid().safeParse(params.get("question")).data : undefined;
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const start = readStartingRecord(params, initialId);
  const available = !initialId && !start.initialDraft && !start.initialInvoice;
  const email = readStartingEmail(params, hashParams, available, location.origin);
  const workflow = readDealWorkflow(params, available && !email.initialEmail && !email.initialEmailQuote);
  return {
    params,
    legacyLink,
    initialShare,
    initialId,
    initialJob,
    initialTurn,
    initialQuestion,
    ...start,
    ...email,
    ...workflow,
    initialContext:
      start.initialDraft ??
      start.initialInvoice?.deal ??
      email.initialEmail ??
      workflow.initialDealFollowUp ??
      workflow.initialTourAsk ??
      start.recordContext,
    recentRecord:
      !start.initialInvoice &&
      !start.initialDraft &&
      !email.initialEmail &&
      !email.initialEmailQuote &&
      !workflow.initialDealFollowUp &&
      !workflow.initialTourAsk &&
      start.recordContext === start.initialLinkedRecord
        ? start.initialLinkedRecord
        : undefined,
  };
}

function readStartingEmail(params: URLSearchParams, hashParams: URLSearchParams, available: boolean, origin: string) {
  const initialEmailQuoteData = available
    ? emailQuoteAsk.safeParse({
        kind: "email",
        id: params.get("email"),
        quote: hashParams.get("quote"),
        ...(params.get("deal") ? { deal_id: params.get("deal") } : {}),
      }).data
    : undefined;
  const initialEmailQuote = initialEmailQuoteData
    ? {
        context: initialEmailQuoteData,
        sender: hashParams.get("sender") || null,
        subject: hashParams.get("subject") || null,
        href: safeEmailQuoteHref(hashParams.get("source_href"), origin),
      }
    : undefined;
  const emailContext = {
    kind: "email",
    id: params.get("email"),
    workflow: params.get("workflow"),
    proposal_id: params.get("proposal"),
  };
  const initialEmail =
    available && !initialEmailQuote
      ? (emailFiling.safeParse(emailContext).data ??
        emailReply.safeParse(emailContext).data ??
        recordRef.safeParse(emailContext).data)
      : undefined;
  return { initialEmail, initialEmailQuote };
}

function readDealWorkflow(params: URLSearchParams, available: boolean) {
  const initialDealFollowUp = available
    ? dealFollowUp.safeParse({ kind: "deal", id: params.get("deal"), workflow: params.get("workflow") }).data
    : undefined;
  const initialTourAsk =
    available && !initialDealFollowUp
      ? tourAskContext.safeParse({
          kind: "deal",
          id: params.get("deal"),
          tour_turn_id: params.get("tour_turn"),
          tour_stop: params.get("tour_stop"),
        }).data
      : undefined;
  const tourQuestion = initialTourAsk
    ? `Tell me more about the “${tourStopLabels[initialTourAsk.tour_stop]}” stop on this deal.`
    : "";
  return { initialDealFollowUp, initialTourAsk, tourQuestion };
}

function readStartingRecord(params: URLSearchParams, initialId: string | null) {
  const initialDraft = initialId
    ? undefined
    : draftRequest.safeParse({
        kind: "reply_draft",
        id: params.get("draft"),
        version: Number(params.get("version")),
      }).data;
  const invoiceDeal = dealRef.safeParse({ kind: "deal", id: params.get("deal") }).data;
  const invoiceKey = params.get("invoice");
  const initialInvoice =
    !initialId &&
    !initialDraft &&
    invoiceDeal &&
    invoiceKey &&
    (z.guid().safeParse(invoiceKey).success || invoiceKey === `awaiting:${invoiceDeal.id}`)
      ? { key: invoiceKey, deal: invoiceDeal }
      : undefined;
  const initialLinkedRecord = !initialId
    ? (invoiceDeal ??
      linkedRecordRef.safeParse({ kind: "lead", id: params.get("lead") }).data ??
      linkedRecordRef.safeParse({ kind: "client", id: params.get("client") }).data ??
      linkedRecordRef.safeParse({ kind: "vendor", id: params.get("vendor") }).data)
    : undefined;
  const initialDealSkill = docDealSkill.safeParse(params.get("skill")).data;
  const recordContext =
    initialLinkedRecord?.kind === "vendor"
      ? ({ ...initialLinkedRecord, skill: "vendor_outreach" } satisfies z.infer<typeof vendorOutreach>)
      : initialLinkedRecord?.kind === "deal" && initialDealSkill
        ? { ...initialLinkedRecord, skill: initialDealSkill }
        : initialLinkedRecord;
  return { initialDraft, initialInvoice, initialLinkedRecord, recordContext };
}

export function questionKey(start: ReturnType<typeof readDocLaunch>, workspace: string | null) {
  const {
    initialEmailQuote,
    initialContext,
    initialTourAsk,
    initialDraft,
    initialInvoice,
    initialEmail,
    initialLinkedRecord,
  } = start;
  if (initialEmailQuote) return `email-quote:${initialEmailQuote.context.id}`;
  if (initialContext?.kind === "client") return `client:${initialContext.id}`;
  if (initialContext && "skill" in initialContext) return `${initialContext.skill}:${initialContext.id}`;
  if (initialContext && "workflow" in initialContext)
    return `${initialContext.workflow}:${"proposal_id" in initialContext ? initialContext.proposal_id : initialContext.id}`;
  if (initialTourAsk) return `tour:${initialTourAsk.id}:${initialTourAsk.tour_turn_id}:${initialTourAsk.tour_stop}`;
  return (
    initialDraft?.id ??
    initialInvoice?.key ??
    initialEmail?.id ??
    initialLinkedRecord?.id ??
    (workspace ? `workspace:${workspace}` : null)
  );
}

export function startingQuestion(
  start: ReturnType<typeof readDocLaunch>,
  hash: string,
  chatId: string | null,
  saved: string,
  launch?: DocPanel["launch"],
) {
  const { initialInvoice, initialEmail, initialLinkedRecord, initialContext, initialDealFollowUp, tourQuestion } =
    start;
  const prefill =
    launch?.question ??
    prefillQuestionFromHash(hash, {
      chatId,
      hasInvoiceOrEmail: Boolean(initialInvoice || initialEmail || initialLinkedRecord),
      hasInitialContext: Boolean(initialContext),
    });
  const homeEntry = !chatId && !initialContext ? new URLSearchParams(hash.slice(1)).get("home") : null;
  const home = homeEntry === "catch-up" ? "Catch me up." : homeEntry === "next-step" ? "Help me add a next step." : "";
  const offered = launch && saved && prefill && saved !== prefill && !launch.send ? prefill : "";
  const fallback = initialDealFollowUp ? "What needs attention on this deal?" : tourQuestion || home;
  const question = (initialEmail && saved) || offered ? saved : (prefill ?? (saved || (chatId ? "" : fallback)));
  return { question, offered, consume: !launch && Boolean(prefill || home) };
}

export function homeReplyDraft(chatId: string | null, saved: string, launch?: DocPanel["launch"]) {
  if (!chatId || launch?.send !== false || !launch.question) return;
  return { question: launch.question, offered: saved === launch.question ? "" : saved, consume: false };
}

export function elapsed(from: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${pad(Math.floor(seconds / 60) % 60)}m`;
}

export function chatHref(id: string | null, shareId?: string, currentHref = location.href) {
  const query = new URLSearchParams();
  const current = new URL(currentHref);
  if (current.searchParams.get("mode") === "live") query.set("mode", "live");
  if (id) query.set("chat", id);
  if (shareId) query.set("share", shareId);
  if (current.pathname === "/doc-chats") {
    if (current.searchParams.has("return_to")) query.set("return_to", docReturnDestination(current));
    if (current.searchParams.get("popout") === "1") query.set("popout", "1");
  }
  return `/doc-chats${query.size ? `?${query}` : ""}`;
}

const chatDay = (date: Date) => Date.parse(centralToday(date)) / 86_400_000;
const centralFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options });
export const chatTimes = {
  today: centralFormat({ hour: "numeric", minute: "2-digit" }),
  week: centralFormat({ weekday: "short" }),
  year: centralFormat({ month: "short", day: "numeric" }),
  older: centralFormat({ month: "short", day: "numeric", year: "numeric" }),
  olderPhone: centralFormat({ month: "numeric", day: "numeric", year: "2-digit" }),
};

export const shareTime = centralFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function chatTime(at: string, now: Date) {
  const date = new Date(at);
  const days = chatDay(now) - chatDay(date);
  const format =
    days === 0
      ? chatTimes.today
      : days > 0 && days < 7
        ? chatTimes.week
        : centralToday(date).slice(0, 4) === centralToday(now).slice(0, 4)
          ? chatTimes.year
          : chatTimes.older;
  const full = format.format(date);
  const short =
    format === chatTimes.today
      ? full.replace(/\s*([AP])M$/u, (_, period: string) => period.toLowerCase())
      : format === chatTimes.older
        ? chatTimes.olderPhone.format(date)
        : full;
  return { full, short };
}

export function draftReviewHref(id: string) {
  return `/inbox/card/${encodeURIComponent(`reply_draft:${id}`)}`;
}

export function conversationPath(id: string) {
  return `/conversations/${encodeURIComponent(id)}`;
}

export const knowledgeDraftOptIn = "?knowledge_draft=1";
export const dealOptIn = `${knowledgeDraftOptIn}&debrief=1`;

export function conversationDetailPath(id: string) {
  return conversationPath(id) + dealOptIn;
}

export function childPath(id: string) {
  return `/child-jobs/${encodeURIComponent(id)}`;
}

export function sharePath(id: string) {
  return `/shares/${encodeURIComponent(id)}`;
}

export function editPath(chatId: string, turnId: string, context: Ask["context"]) {
  return `${conversationPath(chatId)}/turns/${encodeURIComponent(turnId)}/edit${context?.kind === "deal" ? dealOptIn : knowledgeDraftOptIn}`;
}

export function confirmationPath(turnId: string) {
  return `/turns/${encodeURIComponent(turnId)}/confirmation`;
}

export function recordHref(href: string) {
  return href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href) ? href : undefined;
}

export class ConversationUnavailable extends Error {}
export class InvalidDocResponse extends Error {}

export function liveReadDelay(error: unknown): number | undefined {
  if (error instanceof DocRequestFailed) {
    if (error.status === 408 || error.status === 429 || error.status >= 500) return error.retryAfterMs;
    return;
  }
  if (
    error instanceof InvalidDocResponse ||
    error instanceof SyntaxError ||
    error instanceof TypeError ||
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) ||
    (error instanceof Error && "code" in error && error.code === "request_budget_exhausted")
  )
    return 0;
}

export function questionFileRefusal(files: readonly File[]) {
  if (files.some(({ type }) => !questionFileTypes.includes(type))) return "Choose a PDF, JPEG, PNG or WebP file.";
  if (files.length > 4) return "Attach up to four files.";
  if (files.reduce((bytes, file) => bytes + file.size, 0) > 5_000_000) return questionFileSizeMessage;
}

export function askBody({ ask, files }: AskAttempt) {
  if (!files?.length) return ask;
  const body = new FormData();
  body.set("ask", JSON.stringify(ask));
  for (const file of files) body.append("files", file);
  return body;
}

export function questionUploadRefusal(error: unknown) {
  if (!(error instanceof DocRequestFailed)) return;
  const code = docRefusal.safeParse(error.payload).data?.error;
  if (error.status === 422 && code === "unsupported_file")
    return "Doc couldn’t read one of these files. Remove it and choose a valid PDF, JPEG, PNG or WebP.";
  if ((error.status === 413 || error.status === 422) && code === "too_large") return questionFileSizeMessage;
  if (error.status === 409 && code === "key_reuse")
    return "This upload was already used for a different question. Send again to start a new attempt.";
}
