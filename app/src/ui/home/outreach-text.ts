import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";

type OutreachDraft = LeadDailyOutreach["drafts"][number];

// License lists shout every name and city; credentials, entity suffixes and state codes stay capitalized.
const KEEP_CAPS = new Set(
  "APRN ARNP CRNA DC DDS DMD DO DPM DVM LCSW MD NP OD OT PA PC PHD PLLC PT LLC LLP INC II III IV AL FL GA MS NC SC TN TX".split(
    " ",
  ),
);
// Outlook appends the partner's signature, so a typed closing and name would sign the email twice.
// The seeded templates follow the name with a one-line opt-out paragraph, which stays.
const SIGN_OFF =
  /\n+[ \t]*(?:Best regards|Kind regards|Warm regards|Best|Regards|Sincerely|Thanks|Thank you),?[ \t]*\n[ \t]*\p{Lu}[\p{L}.'-]*(?:[ \t]+\p{Lu}[\p{L}.'-]*){0,2}[ \t]*(\n[ \t]*\n[^\n]+)?\s*$/u;
const MARKDOWN_STARS = /\*{1,2}([^*\n]+?)\*{1,2}/g;

const shouting = (text: string) => !/\p{Ll}/u.test(text);
const calmWord = (word: string) => (KEEP_CAPS.has(word) ? word : word.charAt(0) + word.slice(1).toLowerCase());

/** An ALL-CAPS name or place in natural case; text with any lowercase is already as its owner wrote it. */
export function displayCase(text: string): string {
  return shouting(text) ? text.replace(/\p{Lu}+/gu, calmWord) : text;
}

/** The draft as a partner should read it: natural case, no markdown stars and no second signature. */
export function outreachPreview({ name, city, touches }: OutreachDraft) {
  const shouted = [name, city].flatMap((text) => (text && shouting(text) ? (text.match(/\p{Lu}{2,}/gu) ?? []) : []));
  const calm = (text: string) =>
    shouted.reduce(
      (out, word) => out.replace(new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, "gu"), calmWord(word)),
      text.replace(MARKDOWN_STARS, "$1"),
    );
  const first = touches.find(({ step_order }) => step_order === 1);
  return {
    name: displayCase(name),
    city: city && displayCase(city),
    touch: first ? { subject: calm(first.subject), body: calm(first.body).replace(SIGN_OFF, "$1") } : null,
  };
}
