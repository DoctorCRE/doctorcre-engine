const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type EmailDraftRequest = {
  proposal_id: string;
  base_version: number;
  subject: string;
  body: string;
  to?: readonly string[] | undefined;
  cc?: readonly string[] | undefined;
};

export type EmailDraftReceipt = {
  ok: true;
  status: "approved_to_send";
  proposal_id: string;
  version: number;
  subject: string;
  body: string;
  sha256: string;
  to: [string];
  cc: [string];
};

export type EmailDraftSaveReceipt = {
  ok: true;
  proposal_id: string;
  version: number;
  subject: string;
  body: string;
};

export const validEmailDraftAddresses = (value: unknown): value is [string] =>
  Array.isArray(value) &&
  value.length === 1 &&
  typeof value[0] === "string" &&
  /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value[0]);

export const validEmailDraftReceipt = (value: unknown, request: EmailDraftRequest): value is EmailDraftReceipt =>
  isRecord(value) &&
  value.ok === true &&
  value.status === "approved_to_send" &&
  value.proposal_id === request.proposal_id &&
  value.version === request.base_version + 1 &&
  value.subject === request.subject &&
  value.body === request.body &&
  typeof value.sha256 === "string" &&
  /^[a-f0-9]{64}$/.test(value.sha256) &&
  validEmailDraftAddresses(value.to) &&
  validEmailDraftAddresses(value.cc) &&
  JSON.stringify(value.to) === JSON.stringify(request.to) &&
  JSON.stringify(value.cc) === JSON.stringify(request.cc);

export const validEmailDraftSaveReceipt = (
  value: unknown,
  request: EmailDraftRequest,
): value is EmailDraftSaveReceipt =>
  isRecord(value) &&
  value.ok === true &&
  value.proposal_id === request.proposal_id &&
  value.version === request.base_version + 1 &&
  value.subject === request.subject &&
  value.body === request.body;
