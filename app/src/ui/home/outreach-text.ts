import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";

type OutreachDraft = LeadDailyOutreach["drafts"][number];

// License lists shout every name and city; credentials, entity suffixes and state codes stay capitalized.
const KEEP_CAPS = new Set(
  "APRN ARNP CRNA DC DDS DMD DO DPM DVM LCSW MD NP OD OT PA PC PHD PLLC PT LLC LLP INC II III IV AL FL GA MS NC SC TN TX".split(
    " ",
  ),
);
const shouting = (text: string) => !/\p{Ll}/u.test(text);
const calmWord = (word: string) => (KEEP_CAPS.has(word) ? word : word.charAt(0) + word.slice(1).toLowerCase());

/** An ALL-CAPS name or place in natural case; text with any lowercase is already as its owner wrote it. */
export function displayCase(text: string): string {
  return shouting(text) ? text.replace(/\p{Lu}+/gu, calmWord) : text;
}

/** The prospect in natural case beside Touch 1 exactly as the Engine will queue it. */
export function outreachPreview({ name, city, touches }: OutreachDraft) {
  const first = touches.find(({ step_order }) => step_order === 1);
  return {
    name: displayCase(name),
    city: city && displayCase(city),
    touch: first ? { subject: first.subject, body: first.body } : null,
  };
}
