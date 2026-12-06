import type { StepItemProgressReceipt, StepItemProgressRequest } from "../../../shared/deals.ts";
import { readAppResponseJson } from "./failure-report.ts";
import { record } from "./step-checklist.ts";

export { stepChecklist } from "./step-checklist.ts";

type Change = Omit<StepItemProgressRequest, "idempotency_key">;
type Sender = (path: string, init: RequestInit) => Promise<Response>;

let commands = {};
const changed = new Set(["version_conflict", "step_ended", "not_found", "reload_deals"]);

function stepItemProgressReceipt(value: unknown): (StepItemProgressReceipt & { change_id: number }) | null {
  if (!record(value)) return null;
  const { next_step_id, item_id, change_id } = value;
  return typeof next_step_id === "string" &&
    typeof item_id === "string" &&
    typeof change_id === "number" &&
    Number.isSafeInteger(change_id)
    ? { next_step_id, item_id, change_id }
    : null;
}

export async function saveStepItemProgress(
  actor: string,
  stepId: string,
  itemId: string,
  change: Change,
  send: Sender,
): Promise<{ refresh: boolean; message: string }> {
  const { performCommand, pendingCommand, settleCommand } = await import(
    new URL("./command-feedback.mjs", import.meta.url).href
  );
  const operationKey = `step-item:${actor}:${stepId}:${itemId}`;
  const pending = pendingCommand(commands, operationKey);
  const retry = pending?.request.completed === change.completed ? pending.request : null;
  // A reverse click means the displayed item already matches the unanswered request.
  if (pending?.status === "unknown" && !retry) commands = settleCommand(commands, operationKey, { status: "ok" });
  const result = await performCommand({
    operationKey,
    args: retry ?? change,
    getState: () => commands,
    setState: (next: object) => {
      commands = next;
    },
    newKey: () => crypto.randomUUID(),
    call: async (body: StepItemProgressRequest) => {
      const response = await send(
        `/api/engine/next-steps/${encodeURIComponent(stepId)}/items/${encodeURIComponent(itemId)}/progress`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        },
      );
      const receipt = await readAppResponseJson(response, "Could not read the item progress response.");
      if (!response.ok)
        throw Object.assign(Error("Item progress refused"), { status: response.status, payload: receipt });
      const saved = stepItemProgressReceipt(receipt);
      if (!saved || saved.next_step_id !== stepId || saved.item_id !== itemId || saved.change_id < body.base_version)
        throw Error("Item progress receipt unavailable");
      return { ok: true };
    },
  });
  if (result.status === "ok") return { refresh: true, message: "" };
  if (changed.has(result.code)) return { refresh: true, message: "This step changed. Review the latest version." };
  return {
    refresh: false,
    message:
      result.status === "unknown"
        ? "Could not confirm this item changed. Try again."
        : "Could not save this item. Try again.",
  };
}
