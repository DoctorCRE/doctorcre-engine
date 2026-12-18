export type EmailActionRequest = {
  proposal_id: string;
  base_version: number;
  note?: string | undefined;
  disposition?: string | undefined;
  deferred_until?: string | undefined;
  deal?: string | undefined;
};

export type EmailActionReceipt = { kind: "deferred"; until: string } | { kind: "confirmed" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function requireEmailActionReceipt(
  method: string,
  request: EmailActionRequest,
  receipt: unknown,
  activityId?: string,
): EmailActionReceipt {
  if (
    !isRecord(receipt) ||
    receipt.ok !== true ||
    receipt.proposal_id !== request.proposal_id ||
    receipt.version !== request.base_version + 1 ||
    receipt.note !== request.note
  ) {
    throw Error("Unconfirmed action receipt");
  }
  if (method === "snoozeEmailProposal") {
    if (
      receipt.status !== "pending" ||
      receipt.disposition !== "deferred" ||
      typeof receipt.deferred_until !== "string" ||
      Date.parse(receipt.deferred_until) !== Date.parse(request.deferred_until || "")
    ) {
      throw Error("Unconfirmed deferral receipt");
    }
    return { kind: "deferred", until: receipt.deferred_until };
  }
  if (
    receipt.status !== "confirmed" ||
    receipt.disposition !== (request.disposition || "handled") ||
    (method === "confirmEmailFiling" &&
      (receipt.deal !== request.deal ||
        typeof receipt.activity_id !== "string" ||
        (activityId !== undefined && receipt.activity_id !== activityId)))
  ) {
    throw Error("Unconfirmed filing receipt");
  }
  return { kind: "confirmed" };
}
