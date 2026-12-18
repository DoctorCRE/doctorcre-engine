import { type SessionFetch, sessionFetch } from "../../../js/private-session.js";
import { type DeadlineClock, readWithDeadline } from "./current-read.ts";

export type McpOutcome =
  | { kind: "payload"; payload: unknown; isError: boolean }
  | { kind: "authorization"; status: number }
  | { kind: "unconfirmed"; reason: string; status?: number; body?: string; payload?: unknown; cause?: unknown };

export type McpRequestOptions = {
  fetchImpl?: SessionFetch | undefined;
  headers?: Record<string, string> | undefined;
  typedContent?: boolean | undefined;
  clock?: DeadlineClock | undefined;
};

export type McpCallOptions = {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  headers?: Record<string, string> | undefined;
};

type McpResponseLike = {
  ok: boolean;
  status: number;
  text?: (() => Promise<string>) | undefined;
  json(): Promise<unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorName(error: unknown): string | undefined {
  return isRecord(error) && typeof error.name === "string" ? error.name : undefined;
}

async function readHttpFailure(response: McpResponseLike, status: number): Promise<McpOutcome> {
  let body = "";
  let payload: unknown;
  try {
    if (response.text) {
      body = await response.text();
      payload = JSON.parse(body);
    } else {
      payload = await response.json();
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && errorName(error) !== "AbortError") {
      console.warn("Could not read the MCP error response", { status });
    }
  }
  return { kind: "unconfirmed", reason: "http", status, body: body.slice(0, 500), payload };
}

function extractText(
  content: unknown,
  typedContent: boolean,
): { ok: true; text: string } | { ok: false; reason: string } {
  if (!Array.isArray(content)) return { ok: false, reason: "content" };
  if (typedContent) {
    const valid = content.every(
      (item) =>
        isRecord(item) && typeof item.type === "string" && (item.type !== "text" || typeof item.text === "string"),
    );
    if (!valid) return { ok: false, reason: "content" };
    const textItem = content.find((item) => isRecord(item) && item.type === "text");
    const text = isRecord(textItem) && typeof textItem.text === "string" ? textItem.text : undefined;
    return text === undefined ? { ok: false, reason: "missing" } : { ok: true, text };
  }
  const first = content[0];
  const text = isRecord(first) && typeof first.text === "string" ? first.text : undefined;
  return text === undefined ? { ok: false, reason: "missing" } : { ok: true, text };
}

function parseEnvelope(envelope: unknown, status: number, typedContent: boolean): McpOutcome {
  if (isRecord(envelope) && envelope.error) {
    return { kind: "unconfirmed", reason: "rpc", status, cause: envelope.error };
  }
  const result = isRecord(envelope) && isRecord(envelope.result) ? envelope.result : null;
  const extracted = extractText(result?.content, typedContent);
  if (!extracted.ok) return { kind: "unconfirmed", reason: extracted.reason, cause: envelope };
  let payload: unknown;
  try {
    payload = JSON.parse(extracted.text);
  } catch (cause) {
    return { kind: "unconfirmed", reason: "payload", cause };
  }
  return { kind: "payload", payload, isError: Boolean(result?.isError) };
}

// Transport facts only. Success and authoritative business refusal belong to
// the domain client, which knows the command and its versioned contract.
export function createMcpRequests({
  fetchImpl = sessionFetch,
  headers = {},
  typedContent = true,
  clock,
}: McpRequestOptions = {}) {
  let id = 0;
  return async (
    name: string,
    args: unknown = {},
    { signal, timeoutMs, headers: operationHeaders = {} }: McpCallOptions = {},
  ): Promise<McpOutcome> => {
    const request = async (requestSignal: AbortSignal | undefined): Promise<McpOutcome> => {
      let response: McpResponseLike;
      try {
        response = await fetchImpl("/mcp", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", ...headers, ...operationHeaders },
          ...(requestSignal ? { signal: requestSignal } : {}),
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
        });
      } catch (cause) {
        return { kind: "unconfirmed", reason: "network", cause };
      }
      const status = response.status;
      if (status === 401 || status === 403) return { kind: "authorization", status };
      if (!response.ok) return readHttpFailure(response, status);
      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch (cause) {
        return { kind: "unconfirmed", reason: "envelope", status, cause };
      }
      return parseEnvelope(envelope, status, typedContent);
    };
    try {
      return await (timeoutMs ? readWithDeadline(request, { signal, timeoutMs, clock }) : request(signal));
    } catch (cause) {
      return { kind: "unconfirmed", reason: "deadline", cause };
    }
  };
}

export function unknownMcpOutcome(cause: unknown): Error & { code: "unknown_outcome"; cause: unknown } {
  return Object.assign(new Error("The server did not confirm the result. Retry the same request key."), {
    code: "unknown_outcome" as const,
    cause,
  });
}
