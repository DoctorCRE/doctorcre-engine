import { uuidv4 } from "../../../js/uuid.js";
import {
  beginCommand,
  type CommandEntry,
  type CommandRequest,
  classifyCommandOutcome,
  commandMessage,
  settleCommand,
  stableText,
} from "./command-feedback.ts";

export type RetainedSend<Binding> = (request: Readonly<CommandRequest>, binding: Binding) => Promise<unknown>;

type RetainedEntry<Binding> = CommandEntry & {
  method?: string | undefined;
  sendRequest?: RetainedSend<Binding> | undefined;
  promise?: Promise<unknown> | undefined;
};

type RetainedState<Binding> = Record<string, RetainedEntry<Binding>>;

export type RetainedCommandsOptions<Binding> = {
  newKey?: (() => string) | undefined;
  scope?: (() => Binding | Promise<Binding>) | undefined;
};

function attachPending(error: unknown, request: Readonly<CommandRequest>, method: string | undefined): void {
  if (typeof error === "object" && error !== null) {
    Object.assign(error, { pendingRequest: request, pendingMethod: method });
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

function resolvePriorEmail<Binding>(
  prior: RetainedEntry<Binding> | undefined,
  method: string | undefined,
  args: Record<string, unknown>,
  fallbackSend: RetainedSend<Binding>,
): { joined?: Promise<unknown>; sendRequest: RetainedSend<Binding> } {
  if (!prior || !method) return { sendRequest: fallbackSend };
  if (prior.method !== method || stableText(prior.request) !== stableText(args)) {
    throw Object.assign(new Error("Reconcile the original email action before continuing."), {
      code: "unresolved_command",
      pendingMethod: prior.method,
      pendingRequest: structuredClone(prior.request),
    });
  }
  if (prior.status === "pending" && prior.promise) return { joined: prior.promise, sendRequest: fallbackSend };
  return { sendRequest: prior.sendRequest ?? fallbackSend };
}

/**
 * Retain one exact, session-bound request until its server outcome is known.
 * Callers validate successful domain receipts in sendRequest and return ok:true.
 * This is in-memory recovery: keep the tab open while an outcome is unknown.
 */
export function createRetainedCommands<Binding = null>({
  newKey = uuidv4,
  scope,
}: RetainedCommandsOptions<Binding> = {}) {
  let commands: RetainedState<Binding | null> = {};
  const bindings = new Map<string, Binding | null>();

  function settleAndPrune(operationKey: string, outcome: ReturnType<typeof classifyCommandOutcome>): boolean {
    commands = settleCommand(commands, operationKey, outcome);
    if (!commands[operationKey]) {
      bindings.delete(operationKey);
      return true;
    }
    return false;
  }

  async function dispatch(
    operationKey: string,
    request: Readonly<CommandRequest>,
    binding: Binding | null,
    sendRequest: RetainedSend<Binding | null>,
    method: string | undefined,
    isResend: boolean,
  ): Promise<unknown> {
    try {
      const response = await sendRequest(request, binding);
      const outcome = classifyCommandOutcome({ response });
      if (outcome.status === "unknown") {
        throw Object.assign(new Error("Outcome unknown. Check outcome replays the original request."), {
          code: "unknown_outcome",
        });
      }
      settleAndPrune(operationKey, outcome);
      return response;
    } catch (error) {
      const outcome =
        errorCode(error) === "not_sent" && !isResend
          ? { status: "refused", reason: "cancelled" }
          : // eslint-disable-next-line no-restricted-syntax -- Retained command error classification only; 0 automatic attempts, and any retry requires a fresh user action.
            classifyCommandOutcome({ error, retry: isResend });
      if (!settleAndPrune(operationKey, outcome)) attachPending(error, request, method);
      throw error;
    }
  }

  return {
    pending(operationKey: string): Readonly<CommandRequest> | null {
      return commands[operationKey]?.request || null;
    },
    details(operationKey: string): { method: string | undefined; request: CommandRequest } | null {
      const entry = commands[operationKey];
      return entry ? { method: entry.method, request: structuredClone(entry.request) } : null;
    },
    async send(
      operationKey: string,
      args: Record<string, unknown>,
      sendRequest: RetainedSend<Binding | null>,
      method?: string,
    ): Promise<unknown> {
      const observed = commands[operationKey];
      const observedBinding = bindings.get(operationKey);
      let binding: Binding | null;
      try {
        binding = scope ? await scope() : null;
      } catch (error) {
        const prior = commands[operationKey];
        if (prior) attachPending(error, prior.request, prior.method);
        throw error;
      }
      const prior = method && observed?.status === "pending" ? observed : commands[operationKey];
      const priorBinding = prior === observed ? observedBinding : bindings.get(operationKey);
      if (prior && priorBinding !== binding) {
        throw Object.assign(
          new Error("Session changed. The original request must be reconciled in its original session."),
          { code: "session_changed" },
        );
      }
      const resolved = resolvePriorEmail(prior, method, args, sendRequest);
      if (resolved.joined) return resolved.joined;
      const existingKey =
        typeof args.idempotency_key === "string" && args.idempotency_key ? args.idempotency_key : null;
      const claim = beginCommand(commands, {
        operationKey,
        args: structuredClone(args),
        newKey: () => existingKey || newKey(),
      });
      commands = claim.state;
      if (!claim.started) {
        throw Object.assign(new Error(commandMessage({ status: claim.status, reason: claim.reason }) ?? undefined), {
          code: claim.reason === "in_flight" ? "command_in_flight" : "unresolved_command",
          pendingRequest: prior?.request ?? claim.pending.request,
        });
      }
      bindings.set(operationKey, binding);
      const entry: RetainedEntry<Binding | null> | undefined = commands[operationKey];
      if (entry) {
        entry.method = method;
        entry.sendRequest = resolved.sendRequest;
      }
      const promise = dispatch(operationKey, claim.request, binding, resolved.sendRequest, method, claim.retry);
      if (entry) entry.promise = promise;
      return promise;
    },
  };
}
