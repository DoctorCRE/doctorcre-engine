import type { SessionFetch } from "./private-session.js";
export type McpOutcome =
  | { kind: "payload"; payload: unknown; isError: boolean }
  | { kind: "authorization"; status: number }
  | { kind: "unconfirmed"; reason: string; status?: number; body?: string; payload?: unknown; cause?: unknown };
export declare function createMcpRequests(options?: {
  fetchImpl?: SessionFetch;
  headers?: Record<string, string>;
  typedContent?: boolean;
}): (
  name: string,
  args?: Record<string, unknown>,
  options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined; headers?: Record<string, string> },
) => Promise<McpOutcome>;
