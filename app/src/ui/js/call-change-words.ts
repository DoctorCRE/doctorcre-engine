// The words for one change a pipeline call made: shared by the applied list
// (call-outcomes.ts) and Call Mode's deal cards. Kept apart so Call Mode,
// which loads with every Deals page, does not carry the list until a call
// has outcomes to show.
import { PHASE_BY_SLUG } from "../../../js/client.js";

export type CallChange = {
  kind?: string | null | undefined;
  payload?: {
    value?: string | null | undefined;
    started_on?: string | null | undefined;
    text?: string | null | undefined;
    next_date?: string | null | undefined;
  } | null;
};

/** A calendar day in the app's own short style ("Nov 3"); the raw value when it is not a date. */
export function dayLabel(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/u.test(value)) return String(value ?? "");
  const at = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(at.getTime()) ? value : at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function callChangeText(change: CallChange | null | undefined): string {
  const payload = change?.payload ?? {};
  if (change?.kind === "phase_move") {
    const slug = payload.value ?? "";
    const phase = (slug && Object.hasOwn(PHASE_BY_SLUG, slug) ? PHASE_BY_SLUG[slug] : slug) || "a new phase";
    return `Phase moved to ${phase}${payload.started_on ? `, started ${dayLabel(payload.started_on)}` : ""}`;
  }
  if (change?.kind === "next_step") {
    return `Next step: ${payload.text || ""}${payload.next_date ? ` · due ${dayLabel(payload.next_date)}` : ""}`;
  }
  return "Change applied from the call";
}
