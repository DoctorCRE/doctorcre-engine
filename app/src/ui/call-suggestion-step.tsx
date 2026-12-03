import { z } from "zod";
import { type CallSuggestionStep, type SeenStep, stepTextKey } from "../../../shared/deals.ts";

export const callSuggestionStep = z
  .object({ next_step_id: z.guid(), change_id: z.int().min(0), what: z.string(), due_on: z.iso.date().nullable() })
  .nullable();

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
