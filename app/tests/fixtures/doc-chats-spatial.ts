// Made-up Ask Doc chats that fill and overfill the workspace for the Ask Doc spatial specs.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 3, 15, minutes)).toISOString();

export const fullChat = {
  id: uuid(9001),
  title: "Example suite comparison with a long title that runs past the chat list",
  created_at: at(0),
  last_message_at: at(50),
};
export const otherChat = { id: uuid(9002), title: "Example chat 02 about a sample lease", created_at: at(-60) };
export const fullChats: Json[] = [
  fullChat,
  ...Array.from({ length: 39 }, (_, index) => ({
    id: uuid(9002 + index),
    title: `Example chat ${String(index + 2).padStart(2, "0")} about a sample lease`,
    created_at: at(-60 * (index + 1)),
    ...(index === 0 && { state: "working" }),
    ...(index === 2 && { state: "waiting_ok" }),
  })),
];

const deal = (index: number, label: string) => ({
  ref: { kind: "deal", id: uuid(9500 + index) },
  label,
  href: `/deals?deal=${uuid(9500 + index)}`,
});
const suiteA = deal(1, "Example suite A");
const suiteB = deal(2, "Example suite B");
const suiteC = deal(3, "Example suite C with a long made-up building name");
const paragraph = (index: number) =>
  `Example paragraph ${index}. The sample landlord offered a made-up rent with an example escalation, and the demo tenant asked for a longer free-rent period before the example permit review closes. The fixture broker expects a signed letter within two weeks.`;

const turn = (index: number, question: string, answer: Json): Json => ({
  id: uuid(9100 + index),
  position: index,
  created_at: at(index * 5),
  question,
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  confirmation: null,
  idempotency_key: uuid(9200 + index),
  answer: { kind: "answer", proposal: null, sources: [], visuals: [], ...answer },
});
const table = {
  kind: "table",
  title: "Example suites side by side",
  columns: ["Suite", "Area", "Rent", "Term", "Free rent", "Landlord work"],
  rows: Array.from({ length: 8 }, (_, row) => [
    { text: `Example suite ${row + 1}`, source: suiteA },
    { text: `${(row + 12) * 100} sq ft` },
    { text: `$${24 + row}.50 / sq ft` },
    { text: `${5 + (row % 3)} years` },
    { text: `${row + 2} months` },
    { text: row % 2 ? "Example paint, carpet and a made-up second exam room" : "As is" },
  ]),
};

export const fullTurns: Json[] = [
  turn(1, "Example question: which sample suites fit the made-up clinic?", {
    text: [1, 2, 3, 4].map(paragraph).join("\n\n"),
    sources: [suiteA, suiteB, suiteC],
  }),
  turn(2, "Example question: put the sample suites side by side.", {
    text: "Example answer. Here are the made-up suites.",
    visuals: [table],
    sources: [suiteA, suiteB],
  }),
  turn(3, "Example question: chart the sample areas.", {
    text: "Example answer with two charts.",
    visuals: [
      {
        kind: "chart",
        title: "Example area by suite",
        chart: "bar",
        unit: "sqft",
        points: [
          { label: "Suite A", value: 2400, sources: [suiteA] },
          { label: "Suite B", value: 1800, sources: [suiteB] },
          { label: "Suite C", value: 3100, sources: [suiteC] },
        ],
      },
    ],
  }),
  turn(4, "Example question: draw the sample approval steps.", {
    text: "Example answer with a diagram.",
    visuals: [
      {
        kind: "diagram",
        title: "Example approval steps",
        mermaid: "flowchart LR\nA[Compare terms] --> B[Review lease] --> C[Sign letter]",
        sources: [suiteA],
      },
    ],
  }),
  turn(5, "Example question: note the made-up landlord call on suite A.", {
    text: "Example answer. I can save this note.",
    proposal: { kind: "note", text: paragraph(5), target: suiteA },
  }),
  turn(6, "Example question: add a sample next step for suite B.", {
    text: "Example answer. I can add this step.",
    proposal: {
      kind: "next_step",
      what: "Example: send the sample letter to the made-up landlord",
      due_on: "2026-12-10",
      target: suiteB,
    },
  }),
  turn(7, "Example question: which sample suite did the demo tenant mean?", {
    kind: "clarification",
    text: "Example clarification. Two made-up suites match; which one did you mean?",
    sources: [suiteA, suiteB],
  }),
  turn(8, "Example question: summarize every made-up term in one long answer.", {
    text: Array.from({ length: 10 }, (_, index) => paragraph(index + 6)).join("\n\n"),
    sources: [suiteC],
  }),
];

const leadJob = (index: number, state: string, question: Json | null, result: Json | null): Json => ({
  id: uuid(9300 + index),
  conversation_id: fullChat.id,
  parent_turn_id: uuid(9101),
  lead_id: uuid(9601 + index),
  queue_position: index + 1,
  prompt: `Example lead job ${index + 1}: check the sample lead's latest made-up email`,
  state,
  retry_of: null,
  question,
  result,
});
export const leadJobs: Json[] = [
  leadJob(0, "needs_answer", { id: uuid(9401), text: "Example: which made-up contact should I email?" }, null),
  leadJob(1, "ready", null, { text: "Example result for a sample lead.", href: `/leads?lead=${uuid(9602)}` }),
  leadJob(2, "working", null, null),
];
