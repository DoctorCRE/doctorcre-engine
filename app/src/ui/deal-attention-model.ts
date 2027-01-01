import type { CommandCenterInput } from "./deal-command-center-model.ts";
import { dateAfter, dayText, plainText } from "./deal-plan-model.ts";

export type WaitingView = { name: string; role: string; reason: string | null };
type AttentionAction =
  | { kind: "proposal" | "step"; id: string }
  | { kind: "reply"; activityId: string; draftId: string | null };
export type AttentionItem = {
  /** Most pressing first: a missed date, an open issue, someone's turn, an unheld suggestion, then an old unanswered email. */
  tone: "overdue" | "issue" | "court" | "suggested" | "reply";
  /** Whose move it is, such as "Ball with Joe". */
  who: { relation: "Ball with" | "Waiting on"; name: string; role: string } | null;
  text: string;
  action: AttentionAction | null;
};
/** `names` holds every wording the Engine uses for the item, so the same step is recognized in each list. */
type Row = { item: AttentionItem; names: string[] };

const TONES: AttentionItem["tone"][] = ["overdue", "issue", "court", "suggested", "reply"];
const UNNAMED_PROPOSAL = "Proposal to review";
const OVERDUE_ISSUE = /\b(?:past due|overdue|was due)\b/i;
const ISSUE_STOP_WORDS = new Set(["past", "overdue", "with", "from", "that", "this", "have", "been", "needs"]);

export const nameKey = (name: string) => name.trim().toLowerCase();
const wordKey = (text: string) => nameKey(text).replace(/\s+/g, " ");
const missedStep = (issue: string) => /^(.+) was due /i.exec(issue)?.[1] ?? null;

/** The Engine's general alerts, each with the test for an issue that says the same thing by name. */
const NAMED_BY = new Map<string, (issue: string, today: string) => boolean>([
  ["Late step", (issue) => missedStep(issue) !== null],
  [
    "Date due within 7d",
    (issue, today) =>
      Array.from({ length: 8 }, (_, days) => dayText(dateAfter(today, days), today)).some((day) =>
        issue.endsWith(` due ${day}`),
      ),
  ],
]);

function echoes(issue: string, title: string) {
  const words = (text: string) => {
    const matches = text.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
    return new Set(matches.filter((word) => !ISSUE_STOP_WORDS.has(word)));
  };
  const titleWords = words(title);
  return [...words(issue)].filter((word) => titleWords.has(word)).length >= 2;
}

function proposalRows(input: CommandCenterInput): Row[] {
  const headings = new Map((input.suggestions ?? []).map(({ id, title }) => [id, plainText(title, Infinity)]));
  const holders = new Map(
    (input.proposal_ball_holders ?? []).flatMap(({ proposal_id, display_name }) =>
      proposal_id && display_name ? [[proposal_id, display_name] as const] : [],
    ),
  );
  const shared = (heading: string) => [...headings.values()].filter((other) => other === heading).length > 1;
  const rows = new Map<string, Row>();
  for (const id of new Set([...headings.keys(), ...holders.keys()])) {
    const heading = headings.get(id);
    const ask = plainText(input.proposal_titles?.[id], Infinity);
    // "Follow-up — Example Deal" says nothing on that deal's own page, so such a row shows the full ask.
    const vague = !heading || heading.includes(input.deal.name) || shared(heading);
    const text = (vague && ask) || heading || UNNAMED_PROPOSAL;
    const holder = holders.get(id);
    const key = wordKey(`${holder ?? ""}\n${text}`);
    if (rows.has(key)) continue;
    rows.set(key, {
      names: [text, heading ?? text].map(wordKey),
      item: {
        tone: holder ? "court" : "suggested",
        who: holder ? { relation: "Ball with", name: holder, role: "" } : null,
        text,
        action: { kind: "proposal", id },
      },
    });
  }
  return [...rows.values()];
}

function waitingRow(input: CommandCenterInput, waiting: WaitingView, rows: readonly Row[]): Row | null {
  const held = rows.some(({ item }) => item.who && nameKey(item.who.name) === nameKey(waiting.name));
  if (waiting.reason === UNNAMED_PROPOSAL && held) return null;
  const text = waiting.reason ?? "";
  return {
    names: [wordKey(text)],
    item: {
      tone: "court",
      who: { relation: "Waiting on", name: waiting.name, role: waiting.role },
      text,
      action: stepAction(input, text),
    },
  };
}

function stepAction(input: CommandCenterInput, title: string | null): AttentionAction | null {
  const step = input.next_actions?.find((step) => step.status === "open" && step.display_title === title);
  return step?.id ? { kind: "step", id: step.id } : null;
}

function distinctIssues(issues: readonly string[], today: string): string[] {
  const texts = issues.map((issue) => plainText(issue, Infinity));
  return texts.filter((text) => {
    // The unanswered email has its own callout.
    if (!text || /^Email unanswered · \d+d$/.test(text)) return false;
    const named = NAMED_BY.get(text);
    return !named || !texts.some((other) => named(other, today));
  });
}

/** Everything on the deal that waits for someone, each proposal or step once, with the most pressing first. */
export function dealAttention(
  input: CommandCenterInput,
  waiting: WaitingView | null,
  issues: readonly string[],
  /** Steps the page already lists, and the Playbook's overdue lead an issue may paraphrase. */
  visible: { steps: ReadonlySet<string>; overdueLead: string | null },
): AttentionItem[] {
  const rows = proposalRows(input);
  const waitingOn = waiting && !visible.steps.has(waiting.reason ?? "") && waitingRow(input, waiting, rows);
  if (waitingOn) rows.push(waitingOn);
  for (const text of distinctIssues(issues, input.today)) {
    const step = missedStep(text);
    const overdue = OVERDUE_ISSUE.test(text);
    if (step !== null && visible.steps.has(step)) continue;
    if (step === null && overdue && visible.overdueLead && echoes(text, visible.overdueLead)) continue;
    const tone = overdue ? "overdue" : "issue";
    const known = rows.find(({ names }) => names.includes(wordKey(step ?? text)));
    if (known) known.item = { ...known.item, tone, ...(overdue && { text }) };
    else rows.push({ names: [wordKey(text)], item: { tone, who: null, text, action: stepAction(input, step) } });
  }
  return rows.map(({ item }) => item).sort((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone));
}
