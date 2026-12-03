import { type CallSuggestionStep, type SeenStep, stepTextKey } from "../../../shared/deals.ts";
import { record } from "./step-checklist.ts";

const stepId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isoDay = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

export function parseCallSuggestionStep(value: unknown): CallSuggestionStep | null {
  if (value === null) return null;
  if (!record(value) || Array.isArray(value)) throw Error("Current next step unavailable");
  const { next_step_id, change_id, what, due_on } = value;
  if (
    typeof next_step_id !== "string" ||
    !stepId.test(next_step_id) ||
    typeof change_id !== "number" ||
    !Number.isSafeInteger(change_id) ||
    change_id < 0 ||
    typeof what !== "string" ||
    (due_on !== null && !isoDay(due_on))
  )
    throw Error("Current next step unavailable");
  return { next_step_id, change_id, what, due_on };
}

export function seenCallStep(step: CallSuggestionStep | null, wording: string | null): SeenStep | null {
  if (!step || wording === null || stepTextKey(step.what) !== stepTextKey(wording)) return null;
  return { next_step_id: step.next_step_id, change_id: step.change_id };
}

export const callStepConflict =
  "The deal’s next step changed before you saved. Review the current next step before accepting again.";

const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export function CurrentCallStep({ step, stale }: { step: CallSuggestionStep | null; stale: boolean }) {
  return (
    <p>
      {stale ? "Previously reviewed next step" : "Current next step"}: {step?.what ?? "None"}
      {step?.due_on && <> · Due {dateLabel.format(new Date(step.due_on))}</>}
    </p>
  );
}
