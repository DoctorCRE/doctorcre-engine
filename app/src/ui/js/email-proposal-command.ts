import {
  type EmailDraftReceipt,
  type EmailDraftRequest,
  validEmailDraftReceipt,
  validEmailDraftSaveReceipt,
} from "./email-draft.ts";

type ErrorInfo = {
  status?: number | undefined;
  code?: string | undefined;
  payload?: { error?: string | undefined; hint?: string | undefined } | undefined;
  pendingRequest?: unknown;
};

type EmailProposalMethod = "editEmailDraft" | "submitEmailDraft" | "confirmEmailNextStep" | "confirmEmailDealProgress";

export type EmailProposalClient = Partial<Record<EmailProposalMethod, (request: unknown) => Promise<unknown>>>;

export type EmailProposalState =
  | {
      method: "editEmailDraft";
      request: EmailDraftRequest;
      to?: readonly string[] | undefined;
      cc?: readonly string[] | undefined;
      [key: string]: unknown;
    }
  | {
      method: "submitEmailDraft";
      request: EmailDraftRequest;
      [key: string]: unknown;
    }
  | {
      method: "confirmEmailNextStep" | "confirmEmailDealProgress";
      request: Record<string, unknown>;
      [key: string]: unknown;
    };

export type EmailProposalResult =
  | {
      status: "editing";
      baseVersion: number;
      subject: string;
      body: string;
      to: readonly string[] | undefined;
      cc: readonly string[] | undefined;
      saved: true;
      message: string;
    }
  | {
      status: "editing";
      baseVersion: number;
      subject: string;
      body: string;
      to: readonly string[] | undefined;
      cc: readonly string[] | undefined;
      conflict: boolean;
      message: string;
    }
  | ({
      status: "editing";
      saved: false;
      conflict: boolean;
      message: string;
    } & EmailProposalState)
  | {
      status: "done";
      receipt?: EmailDraftReceipt | undefined;
      message: string;
    }
  | {
      status: "refused";
      message: string;
    }
  | ({
      status: "unknown";
      request: unknown;
      message: string;
    } & Omit<EmailProposalState, "request">);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function errorInfo(error: unknown): ErrorInfo {
  if (!isRecord(error)) return {};
  const payload = isRecord(error.payload)
    ? {
        error: typeof error.payload.error === "string" ? error.payload.error : undefined,
        hint: typeof error.payload.hint === "string" ? error.payload.hint : undefined,
      }
    : undefined;
  return {
    status: typeof error.status === "number" ? error.status : undefined,
    code: typeof error.code === "string" ? error.code : undefined,
    payload,
    pendingRequest: error.pendingRequest,
  };
}

const HINTED_ERROR =
  /^email_(?:source_owner_mismatch|proposal_(?:confidence_invalid|fields_invalid|source_missing|quote_invalid|evidence_invalid|deal_invalid|not_pending|stale)|new_deal_(?:client_mismatch|not_found)|thread_(?:not_continuous|ambiguous|recipient_changed)|sender_contact_required)$/;

const REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  joe_confirmation_required: "Only Joe can confirm email changes. Joe or Dell can dismiss them.",
  email_draft_recipients_mismatch:
    "Recipients changed. Review updated draft to check the exact To and CC addresses before submitting again.",
  email_draft_not_owner: "Only the partner who received this email can submit its reply.",
  email_draft_copy_address_missing: "The other partner needs an email address before this reply can be submitted.",
  email_draft_already_submitted: "This reply has already been submitted. Refresh to review the current state.",
  partner_dismissal_required: "Only Joe or Dell can dismiss email proposals.",
});

const refusal = (info: ErrorInfo): string => {
  const code = info.payload?.error ?? "";
  if (HINTED_ERROR.test(code) && typeof info.payload?.hint === "string") return info.payload.hint;
  if (Object.hasOwn(REFUSALS, code)) return REFUSALS[code] ?? "";
  if (code.includes("stale") || code === "version_conflict") {
    return "This proposal or deal changed. Refresh and review it again.";
  }
  return "This proposal could not be applied. Refresh and review the deal before trying again.";
};

const DRAFT_SAVE_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  version_conflict: "This draft changed. Reload the draft and review it before saving again.",
  email_draft_not_found: "This draft is no longer available. Reload to review current drafts.",
  email_draft_not_owner: "Only the partner who received this email can save its reply draft.",
  email_draft_not_pending: "This reply is no longer a pending draft. Reload to review its current state.",
  email_draft_empty_body: "Enter a message before saving the draft.",
  email_draft_subject_invalid: "Enter a subject without line breaks before saving the draft.",
  invalid_field_value: "Use a subject of at most 998 characters and a message of at most 20,000 characters.",
  key_reuse: "This save request was already used for different text. Reload before saving again.",
  offline: "You are offline. Reconnect before saving the draft.",
});

const draftSaveRefusal = (code: string): string =>
  (Object.hasOwn(DRAFT_SAVE_REFUSALS, code) ? DRAFT_SAVE_REFUSALS[code] : undefined) ??
  "The draft could not be saved. Reload and review it before trying again.";

function classifyFailure(state: EmailProposalState, info: ErrorInfo): EmailProposalResult {
  const code = info.payload?.error;
  if (state.method === "editEmailDraft" && code && !info.pendingRequest) {
    return {
      ...state,
      status: "editing",
      saved: false,
      conflict: ["version_conflict", "key_reuse", "email_draft_not_pending", "email_draft_not_found"].includes(code),
      message: draftSaveRefusal(code),
    };
  }
  if (code && !info.pendingRequest) {
    if (state.method === "submitEmailDraft") {
      return {
        status: "editing",
        baseVersion: state.request.base_version,
        subject: state.request.subject,
        body: state.request.body,
        to: state.request.to,
        cc: state.request.cc,
        conflict: ["version_conflict", "email_draft_recipients_mismatch"].includes(code),
        message: refusal(info),
      };
    }
    return { status: "refused", message: refusal(info) };
  }
  return {
    ...state,
    request: info.pendingRequest || state.request,
    status: "unknown",
    message: "Outcome unknown. Check outcome to recover the original request.",
  };
}

export async function submitEmailProposal(
  client: EmailProposalClient,
  state: EmailProposalState,
): Promise<EmailProposalResult> {
  try {
    const fn = client[state.method];
    if (typeof fn !== "function") throw Error(`Unknown proposal method ${state.method}`);
    const result = await fn(state.request);
    if (state.method === "editEmailDraft") {
      if (!validEmailDraftSaveReceipt(result, state.request)) throw Error("Unconfirmed draft save receipt");
      return {
        status: "editing",
        baseVersion: result.version,
        subject: result.subject,
        body: result.body,
        to: state.to,
        cc: state.cc,
        saved: true,
        message: "Saved as a draft. Nothing was sent.",
      };
    }
    if (state.method === "submitEmailDraft") {
      if (!validEmailDraftReceipt(result, state.request)) throw Error("Unconfirmed receipt");
      return {
        status: "done",
        receipt: result,
        message: "Submitted for sending. Delivery is not yet confirmed.",
      };
    }
    if (!isRecord(result) || result.status !== "confirmed" || result.requires_confirmation !== false) {
      throw Error("Unconfirmed receipt");
    }
    return { status: "done", message: "Confirmed." };
  } catch (error) {
    const info = errorInfo(error);
    if (info.status === 401 || info.status === 403 || info.code === "session_changed") throw error;
    return classifyFailure(state, info);
  }
}
