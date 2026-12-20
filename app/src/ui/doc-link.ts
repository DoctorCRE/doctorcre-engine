import { z } from "zod";
import {
  type DocChoice,
  type DocChoices,
  type DocFolderPresence,
  type DocLinkProtocol,
  type DocLinkStatus,
  type DocPicker,
  type DocProvider,
  type DocReadinessCode,
  reportedDocLinkReason,
} from "../../../shared/doc.ts";
import { reportAppFailure } from "./failure-report.ts";

// Link data is parsed on pages with a content security policy that blocks eval.
z.config({ jitless: true });

const path = "/api/engine/doc/link";

const docLinkMessages = {
  not_set_up: "Doc isn't set up on your Mac yet.",
  mac_off: "Doc answers when your Mac is on.",
  signed_out: "On the Mac that runs Doc, sign in again to the AI app Doc was set up with.",
  unavailable: "Doc cannot start chat on your Mac right now.",
  plan_limited: "Doc is paused until your model's plan resets.",
  ready: "Doc is ready on your Mac.",
} as const;

export type { DocLinkStatus };
export const docProvider = z.enum(["claude", "codex", "grok", "gemini"]);
export type { DocProvider };
export const providerNames: Record<DocProvider, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok",
  gemini: "Gemini",
};
export const docEffort = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);
const docChoice = z.object({
  provider: docProvider,
  model: z.string().nullable(),
  effort: docEffort.nullable(),
}) satisfies z.ZodType<DocChoice>;
export const docChoices = z.object({ first: docChoice, second: docChoice.nullable() }) satisfies z.ZodType<DocChoices>;
const docPicker = z.object({
  choice: docChoices,
  providers: z.array(
    z.object({
      provider: docProvider,
      readiness: z.enum(["ready", "signed_out", "plan_limited"]).nullable(),
      models: z.array(z.object({ id: z.string(), label: z.string(), efforts: z.array(docEffort) })),
    }),
  ),
}) satisfies z.ZodType<DocPicker>;
const docLinkProtocol = z.object({
  installed: z.int32().nonnegative().nullable(),
  expected: z.int32().positive(),
}) satisfies z.ZodType<DocLinkProtocol>;
const docLocalFolder = z.union([
  z.object({ status: z.literal("unconfigured") }),
  z.object({
    link_id: z.uuid(),
    canonical_root: z
      .string()
      .startsWith("/")
      .max(2048)
      .refine((path) => [...path].every((character) => character >= " " && character !== "\u007f")),
    status: z.enum(["ready", "root_changed", "folder_not_writable"]),
  }),
]) satisfies z.ZodType<DocFolderPresence | { status: "unconfigured" }>;

export type { DocChoice, DocPicker };

export type DocLink = {
  status: DocLinkStatus;
  backend: DocProvider | null;
  resetsAt?: string;
  reason?: string;
  picker?: DocPicker;
  protocol?: DocLinkProtocol;
  localFolder?: z.infer<typeof docLocalFolder>;
};

const codeStatuses: Record<DocReadinessCode, DocLinkStatus> = {
  doc_not_set_up: "not_set_up",
  doc_mac_off: "mac_off",
  doc_signed_out: "signed_out",
  doc_unavailable: "unavailable",
  doc_plan_limit: "plan_limited",
  doc_ready: "ready",
};

function isReadinessCode(code: unknown): code is DocReadinessCode {
  return typeof code === "string" && Object.hasOwn(codeStatuses, code);
}

function statusForCode(code: unknown): DocLinkStatus | undefined {
  return isReadinessCode(code) ? codeStatuses[code] : undefined;
}

export function docLinkMessage(status: DocLinkStatus, backend: DocProvider | null, resetsAt?: string | null) {
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  const model = backend ? providerNames[backend] : null;
  if (status === "plan_limited" && Number.isFinite(reset)) {
    const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(reset);
    return `Doc is paused until your ${model ?? "model's"} plan resets at ${time}.`;
  }
  if (model && status === "signed_out") return `Sign in to ${model} on your Mac.`;
  if (model && status === "plan_limited") return `Doc is paused until your ${model} plan resets.`;
  return docLinkMessages[status];
}

export function waitingMessage(
  text: string | null,
  code: string | null | undefined,
  backend: DocProvider | null,
  resetsAt?: string | null,
) {
  const status = statusForCode(code);
  if (status === "ready") return text;
  if (status === "unavailable") return text || docLinkMessage(status, backend);
  if (status) return docLinkMessage(status, backend, resetsAt);
  if (text === "Sign in to Claude Code on your Mac.") return docLinkMessage("signed_out", backend);
  if (text === "Doc is paused until your Claude plan resets.") return docLinkMessage("plan_limited", backend, resetsAt);
  return text;
}

const reauthRequired = z.object({
  error: z.literal("reauth_required"),
  reauth_url: z.string().startsWith("/auth/reauth?"),
});

// The Engine refuses some security changes until the partner confirms with Google again.
export async function reauthUrl(response: Response): Promise<string | null> {
  if (response.status !== 403) return null;
  const body: unknown = await response.json().catch(() => null);
  return reauthRequired.safeParse(body).data?.reauth_url ?? null;
}

export type DocLinkRequest = (path: string, init: RequestInit) => Promise<Response>;
type DocLinkWrite = (path: string, init: RequestInit, options: { recheckForbidden: boolean }) => Promise<Response>;

export class DocLinkReauthRequired extends Error {
  readonly url: string;
  constructor(url: string) {
    super("Doc link needs a recent Google sign-in");
    this.url = url;
  }
}

function isDocLinkStatus(value: unknown): value is DocLinkStatus {
  return typeof value === "string" && Object.hasOwn(docLinkMessages, value);
}

export async function requestDocLink(request: DocLinkWrite, method: "GET" | "POST", suffix = "", signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const response = await request(
    path + suffix,
    { method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
    // A refused write keeps the view signed in so the refusal can be shown.
    { recheckForbidden: method === "POST" },
  );
  const reauth = await reauthUrl(response);
  if (reauth) throw new DocLinkReauthRequired(reauth);
  if (!response.ok) throw Object.assign(Error("Doc link unavailable"), { status: response.status });
  return response;
}

export async function readDocLinkStatus(request: DocLinkRequest, signal?: AbortSignal): Promise<DocLink | null> {
  try {
    const response = await requestDocLink(request, "GET", "", signal);
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return null;
    const status =
      statusForCode("readiness_code" in data ? data.readiness_code : null) ??
      ("status" in data && isDocLinkStatus(data.status) ? data.status : undefined);
    if (!status) return null;
    const backend =
      docProvider.safeParse("provider" in data ? data.provider : "backend" in data ? data.backend : null).data ?? null;
    const resetsAt = "resets_at" in data && typeof data.resets_at === "string" ? data.resets_at : null;
    const reason = status === "unavailable" && "reason" in data ? reportedDocLinkReason(data.reason) : undefined;
    const picker = docPicker.safeParse(data).data;
    const protocol = docLinkProtocol.safeParse("protocol" in data ? data.protocol : undefined).data;
    const localFolder = docLocalFolder.safeParse("local_folder" in data ? data.local_folder : undefined).data;
    return {
      status,
      backend,
      ...(reason && { reason }),
      ...(resetsAt && { resetsAt }),
      ...(picker && { picker }),
      ...(protocol && { protocol }),
      ...(localFolder && { localFolder }),
    };
  } catch (error) {
    if (!signal?.aborted) reportAppFailure("Could not read Doc link status.", error);
    return null;
  }
}

export type DocRecordScope = { kind: "deal" | "lead" | "client" | "email"; id: string };

export type DocQuestionScope =
  | DocRecordScope
  | { kind: "email"; id: string; workflow: "email_filing"; proposal_id: string }
  | { kind: "reply_draft"; id: string; version: number };

const conversationReceipt = z.object({ conversation_id: z.guid() });

export async function submitScopedDocQuestion(
  request: DocLinkRequest,
  context: DocQuestionScope | undefined,
  question: string,
  idempotencyKey: string,
) {
  const answer = await request("/api/engine/doc/turns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({ question, context, idempotency_key: idempotencyKey }),
  });
  if (!answer.ok) throw Error("Doc request unavailable.");
  return conversationReceipt.parse(await answer.json()).conversation_id;
}
