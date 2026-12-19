// V5-UX-B03 — the Deals board's decisions, with no DOM in sight.
//
// Everything this module answers is a question about records and words: which
// columns exist and in what order, which column a record sits in, what a move
// would send, which of the optional follow-ups the person actually filled in,
// and what each of those says in the dock. js/pipeline.js does the painting and
// the sending; it decides nothing that is written down here.
//
// Two rules shape the file:
//
//   1. The phases follow the record layer's own `deal_phase` order, and the
//      map between a phase slug and what a person reads is ONE-TO-ONE. The map
//      that shipped before this slice sent two different phases — `research`
//      and `site_selection` — to a single board label, so writing that label
//      back relocated a site-selection deal into research (defect 5e355b84).
//      A round trip through this table returns the slug it started from.
//   2. Nothing here claims a gate. CARR checks a phase change for a non-empty
//      value and an existing record and NOTHING else: no transition table, no
//      precondition, no required evidence. The completion dialog therefore
//      collects things that have honest homes — a note, a next step, a critical
//      date — and says so in those words. A sentence that implied permission
//      would be a lie about the server.

/** `slug` is the record layer's `deal_phase`, `value` the client's UI phase, `label` what the board prints. */
export type PipelineColumn = Readonly<{ slug: string; value: string; label: string }>;

/**
 * The eight phases, in the table's order.
 *
 * `value` is what the client interface already speaks, because the board read,
 * the write and the fixture's own validation all go through it; `label` is what
 * the Kanban prints. They differ in exactly two places, and deliberately: the
 * Deal Room table at /deals has shown "On Deck" and "Diligence" for as long as
 * it has existed and its markup is pinned by several suites, so this surface
 * displays the phase's own name over the client's value rather than renaming a
 * shipped column out from under those tests.
 */
export const COLUMNS: readonly PipelineColumn[] = Object.freeze(
  [
    { slug: "pending", value: "On Deck", label: "Prospective Client" },
    { slug: "research", value: "Research", label: "Research" },
    { slug: "site_selection", value: "Site selection", label: "Site Selection" },
    { slug: "negotiation", value: "Negotiation", label: "Negotiating" },
    { slug: "legal", value: "Legal", label: "Legal" },
    { slug: "due_diligence", value: "Diligence", label: "Due Diligence" },
    { slug: "closing", value: "Closing", label: "Closing" },
    { slug: "closed", value: "Closed", label: "Closed" },
  ].map((column) => Object.freeze(column)),
);

/** Phase destinations on the open board. Closing remains available in deal details. */
export const OPEN_COLUMNS: readonly PipelineColumn[] = Object.freeze(
  COLUMNS.filter((column) => column.slug !== "closed"),
);

/** The column whose slug is this, or null. Never a guess. */
export function columnBySlug(slug: unknown): PipelineColumn | null {
  return COLUMNS.find((column) => column.slug === slug) || null;
}

/** The column whose UI phase value is this, or null. */
export function columnByValue(value: unknown): PipelineColumn | null {
  return COLUMNS.find((column) => column.value === value) || null;
}

export function boardColumnLabel(column: PipelineColumn): string {
  return column.slug === "pending" ? "Prospects" : column.label;
}

/** What a person should read for a UI phase value; the value itself if unknown. */
export function columnLabel(value: unknown): string {
  return columnByValue(value)?.label || String(value ?? "");
}

type BoardRow = { id?: unknown; name?: unknown; phase?: unknown; operating_state?: unknown; seen?: unknown };

/**
 * Split the board's rows into the parked lane and the seven open columns, in
 * table order. A parked deal goes to the lane whatever its phase.
 *
 * A record whose phase is not one of the eight is NOT dropped and NOT filed
 * under a guess: it is returned separately, so the page can say that the board
 * holds something this surface cannot place instead of quietly hiding it.
 */
export function groupByColumn<T extends BoardRow>(deals: readonly (T | null | undefined)[] | null | undefined) {
  const rows = Array.isArray(deals) ? deals : [];
  const columns: (PipelineColumn & { deals: T[] })[] = OPEN_COLUMNS.map((column) => ({ ...column, deals: [] }));
  const byValue = new Map(columns.map((column) => [column.value, column]));
  const parked: T[] = [];
  const unplaced: T[] = [];
  for (const deal of rows) {
    if (!deal || typeof deal !== "object") continue;
    const column = typeof deal.phase === "string" ? byValue.get(deal.phase) : undefined;
    if (deal.operating_state === "parked") parked.push(deal);
    else if (column) column.deals.push(deal);
    else if (deal.phase !== "Closed" && deal.phase !== "closed") unplaced.push(deal);
  }
  return { columns, parked, unplaced };
}

/** Null `openCount` means the engine reported the count unavailable. */
export function boardHeadline(
  { columns }: { columns: readonly { deals: readonly unknown[] }[] },
  openCount?: number | null,
): string {
  const open = openCount === undefined ? columns.reduce((sum, column) => sum + column.deals.length, 0) : openCount;
  return open === null ? "Open count unavailable" : `${open} open`;
}

export type MoveIntent = Readonly<{
  deal: string;
  name: string;
  field: "phase";
  value: string;
  from: string | null;
  seen?: number;
  from_label: string;
  to: string;
  to_label: string;
  wonOrLost?: boolean;
}>;

/**
 * What a drop would change, or null when it would change nothing.
 *
 * The value is the client interface's UI phase, because that is the vocabulary
 * `patchDealField` takes in both adapters; the slug travels alongside it so a
 * caller can name the column without translating back.
 */
export function moveIntent(deal: BoardRow | null | undefined, toSlug: unknown): MoveIntent | null {
  if (!deal?.id) return null;
  const to = columnBySlug(toSlug);
  if (!to) return null;
  const from = columnByValue(deal.phase);
  if (from && from.slug === to.slug) return null;
  return Object.freeze({
    deal: String(deal.id),
    name: String(deal.name || "this record"),
    field: "phase",
    value: to.value,
    from: from ? from.slug : null,
    ...(typeof deal.seen === "number" && Number.isSafeInteger(deal.seen) && { seen: deal.seen }),
    from_label: from ? from.label : String(deal.phase ?? "an unplaced phase"),
    to: to.slug,
    to_label: to.label,
  });
}

/** The move, said the way a person reading a receipt would say it. */
export function moveSummary(intent: MoveIntent | null | undefined): string {
  if (!intent) return "";
  return `${intent.name} → ${intent.to_label}`;
}

/** The title the completion dialog carries. */
export function moveTitle(intent: MoveIntent | null | undefined): string {
  return intent ? `Move this deal to ${intent.to_label}?` : "Move";
}

/**
 * The one extra sentence the Closed column owes.
 *
 * A phase patch to `closed` leaves the deal's outcome NULL, and the board view
 * keeps every record whose outcome is NULL — so the card would land in Closed
 * with nothing said about how it ended. `update-deal` is now pinned on this
 * app's interface, so the Closed dialog collects the outcome and the closing
 * date and writes them, and this sentence says exactly what will be written.
 * It still claims no gate: CARR checks the outcome against its own enum and
 * nothing else.
 */
export function closedColumnCaption(): string {
  return "Records the outcome and the closing date on the deal.";
}

/**
 * The three outcomes the record layer accepts, and nothing else.
 *
 * `deal_outcome_check` constrains the column to exactly these values, so the
 * dialog offers exactly these values. A fourth chip here would be a write the
 * database refuses after the phase has already moved.
 */
export const DEAL_OUTCOMES = Object.freeze(
  [
    { value: "won", label: "Won" },
    { value: "lost", label: "Lost" },
    { value: "paused", label: "Paused" },
  ].map((entry) => Object.freeze(entry)),
);

/** The slug of the one column that records an outcome. */
export const CLOSED_SLUG = "closed";

/** Is this outcome one the record layer will take? */
export function isDealOutcome(value: unknown): boolean {
  return DEAL_OUTCOMES.some((entry) => entry.value === value);
}

/** The `kind` a critical date created by a phase move carries. */
export const PHASE_DATE_KIND = "phase_effective_date";

const text = (value: unknown) => String(value ?? "").trim();

type CompletionForm = {
  changeReason?: unknown;
  outcome?: unknown;
  closedOn?: unknown;
  wonValue?: unknown;
  lostReason?: unknown;
};
type OutcomeFields = { outcome: string; closed_on?: string; lost_reason?: string; won_value?: number };
export type CompletionStep = { verb: string; args: Record<string, unknown> & { deal: string }; summary: string };
type CompletionPlan = { steps: CompletionStep[]; errors: string[] };

function closingFields(outcome: "won" | "lost", closedOn: string, form: CompletionForm): OutcomeFields | string {
  if (outcome === "lost") {
    const lostReason = text(form.lostReason);
    return lostReason
      ? { outcome, closed_on: closedOn, lost_reason: lostReason }
      : "Enter the reason the deal was lost.";
  }
  if (!text(form.wonValue)) return { outcome, closed_on: closedOn };
  const wonValue = Number(form.wonValue);
  return Number.isFinite(wonValue) && wonValue > 0
    ? { outcome, closed_on: closedOn, won_value: wonValue }
    : "Enter a positive closed value or leave it blank.";
}

function closingPlan(intent: MoveIntent, form: CompletionForm): CompletionPlan {
  const { outcome } = form;
  if (outcome !== "won" && outcome !== "lost") return { steps: [], errors: ["Choose Won or Lost."] };
  const closedOn = text(form.closedOn);
  if (!closedOn) return { steps: [], errors: ["Choose the closing date."] };
  const fields = closingFields(outcome, closedOn, form);
  if (typeof fields === "string") return { steps: [], errors: [fields] };
  const reason = outcome === "won" && text(form.changeReason);
  return {
    errors: [],
    steps: [
      {
        verb: "update-deal",
        args: {
          deal: intent.deal,
          seen_change_id: intent.seen,
          phase_from: intent.from,
          fields,
          ...(reason && { change_reason: reason }),
        },
        summary: `Close ${intent.name}`,
      },
    ],
  };
}

function outcomeStep(intent: MoveIntent, form: CompletionForm): CompletionStep | string {
  const outcome = text(form.outcome);
  if (intent.wonOrLost && outcome !== "won" && outcome !== "lost") return "Choose Won or Lost.";
  if (!outcome) return "Choose the outcome — Won, Lost or Paused — before closing this record.";
  if (!isDealOutcome(outcome)) return "Select won, lost, or paused.";
  const fields: OutcomeFields = { outcome };
  const closedOn = text(form.closedOn);
  if (closedOn) fields.closed_on = closedOn;
  // The money only belongs to a won record. A value typed against Won and
  // then switched to Lost is DROPPED here rather than written, because a
  // lost deal with a won value on it is a record nobody can read honestly.
  const raw = outcome === "won" ? text(form.wonValue) : "";
  if (raw) {
    const amount = Number(raw);
    if (!Number.isFinite(amount)) return "The won value must be a number, or leave it empty.";
    fields.won_value = amount;
  }
  return { verb: "update-deal", args: { deal: intent.deal, fields }, summary: `Outcome ${outcome} on ${intent.name}` };
}

/**
 * The ordered writes one Move would make, and the reasons it cannot be made.
 *
 * For an open phase move or a legacy closing, the phase patch is first: it is the move, and the
 * follow-ups are things a person chose to record alongside it. Each follow-up
 * appears only when it was filled in, and each is its own verb with its own
 * summary because each gets its own idempotency key and its own receipt — a
 * note that fails must never un-move a card the server already moved.
 *
 * The only refusal is the one the record layer itself would make: `add-critical-date`
 * requires a source, so asking for the date without saying where it came from is
 * named here rather than sent and bounced.
 *
 * A legacy move into Closed carries one more step, and it is deliberately LAST: the
 * outcome is a second write on a record the phase patch has already moved, it
 * needs a `base_version` read fresh AFTER that patch, and a refusal on it must
 * leave the card where the server put it. The plan names the step and the
 * fields; the caller supplies `base_version` at the moment it sends, because a
 * version this module captured would already be stale by then.
 */
export function completionPlan(intent: MoveIntent | null | undefined, form: CompletionForm = {}): CompletionPlan {
  if (!intent) return { steps: [], errors: ["There is no move to make."] };
  if (intent.to === CLOSED_SLUG && Number.isSafeInteger(intent.seen)) return closingPlan(intent, form);

  // The reason rides on the phase patch, not a follow-up verb, so it shares the
  // move's write and receipt. A blank box sends no key at all.
  const changeReason = text(form.changeReason);
  const phaseArgs = {
    deal: intent.deal,
    field: "phase",
    value: intent.value,
    ...(changeReason && { change_reason: changeReason }),
  };
  const steps: CompletionStep[] = [{ verb: "patch-deal-field", args: phaseArgs, summary: moveSummary(intent) }];
  if (intent.to !== CLOSED_SLUG) return { steps, errors: [] };
  const outcome = outcomeStep(intent, form);
  if (typeof outcome === "string") return { steps, errors: [outcome] };
  return { steps: [...steps, outcome], errors: [] };
}

/**
 * The column the arrow keys choose next, wrapping at both ends.
 *
 * Right and Down step forward, Left and Up step back — the same pairing the
 * prototype used, because a board that scrolls sideways is read both ways.
 * Anything else returns null, which the caller reads as "this key is not mine".
 */
export function keyboardTarget(
  current: string | null,
  key: string,
  columns: readonly PipelineColumn[] = COLUMNS,
): string | null {
  const list = Array.isArray(columns) ? columns : [];
  if (list.length === 0) return null;
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0;
  if (step === 0) return null;
  const index = list.findIndex((column) => column.slug === current);
  const from = Math.max(index, 0);
  return list[(from + step + list.length) % list.length]?.slug ?? null;
}

type PresenceLease = { deal_id?: unknown; field?: unknown; actor?: unknown };
type PresenceOptions = {
  selfActor?: string | null;
  field?: string | null;
  actorLabel?: ((slug: string) => string) | undefined;
};

/**
 * What a partner's open lease on this record says, or null.
 *
 * Only a lease belonging to someone else is a chip: a person does not need to be
 * told they are editing. Nothing is inferred about what the partner will do.
 */
export function presenceChip(
  presence: readonly (PresenceLease | null | undefined)[] | null | undefined,
  dealId: string,
  options: PresenceOptions = {},
): string | null {
  const leases = Array.isArray(presence) ? presence : [];
  const label = options.actorLabel || ((slug: string) => slug);
  const field = options.field ?? null;
  for (const lease of leases) {
    if (!lease || lease.deal_id !== dealId) continue;
    if (field && lease.field !== field) continue;
    if (options.selfActor && lease.actor === options.selfActor) continue;
    if (!lease.actor) continue;
    const actor = String(lease.actor);
    return `${label(actor) || actor} is editing`;
  }
  return null;
}

// A note or next step can reach this board as a sentence, an object such as
// {text, at}, a list of those, or any of them printed into a string as JSON or
// a Python repr ("[{'text': '...', 'date': '...'}]"). Cards and the panel show
// the sentences only.
const NOTE_KEYS = ["text", "note", "body", "summary", "content", "message"];
const PY_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' };
// The escapes Python's repr writes; a lone backslash matches the last branch.
const PY_ESCAPE = /\\(?:([ntr\\'"])|x([\da-fA-F]{2})|u([\da-fA-F]{4})|U(000[\da-fA-F]{5}|0010[\da-fA-F]{4}))|\\/g;
const PY_DICT = String.raw`\{(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[^{}'"])*\}`;
const PY_FLAT_DICT = new RegExp(`^${PY_DICT}$`);

const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

function dictSentence(raw: string): string | null {
  try {
    return noteText(JSON.parse(raw));
  } catch (error) {
    if (!(error instanceof SyntaxError)) console.warn("Could not read the saved deal note", { name: errorName(error) });
  }
  if (!PY_FLAT_DICT.test(raw)) return null;
  for (const key of NOTE_KEYS) {
    const match = new RegExp(`['"]${key}['"]\\s*:\\s*(['"])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`).exec(raw);
    if (match) return pyString(match[2] ?? "");
  }
  return "";
}

// The text a repr string body stands for, or null when an escape is not one Python writes.
function pyString(body: string): string | null {
  let known = true;
  const text = body.replace(
    PY_ESCAPE,
    (_, ch: string | undefined, x: string | undefined, u: string | undefined, U: string | undefined) => {
      const code = x ?? u ?? U;
      if (ch) return PY_ESCAPES[ch] ?? "";
      if (code) return String.fromCodePoint(parseInt(code, 16));
      known = false;
      return "";
    },
  );
  return known ? text.trim() : null;
}

// A list it cannot read in full prints as written, so no note is silently hidden.
function listSentence(raw: string): string {
  let texts: (string | null)[] | null;
  try {
    const parsed: unknown = JSON.parse(raw);
    texts = Array.isArray(parsed) ? parsed.map(jsonItemText) : pythonListTexts(raw);
  } catch {
    texts = pythonListTexts(raw);
  }
  return !texts || texts.includes(null) ? raw : texts.filter(Boolean).join("; ");
}

function jsonItemText(item: unknown): string | null {
  if (typeof item === "string") return noteText(item) || (item.trim() ? null : "");
  if (item && typeof item === "object" && !Array.isArray(item)) return noteText(item) || null;
  return null;
}

const PY_ITEM = String.raw`(${PY_DICT})|'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"`;
const PY_ITEMS = new RegExp(PY_ITEM, "g");
const PY_LIST = new RegExp(String.raw`^\[\s*(?:${PY_ITEM})(?:\s*,\s*(?:${PY_ITEM}))*\s*\]$`);

function pythonListTexts(raw: string): (string | null)[] | null {
  if (!PY_LIST.test(raw)) return null;
  return [...raw.matchAll(PY_ITEMS)].map(([, dict, single, double]) =>
    dict ? dictSentence(dict) || null : pyString(single ?? double ?? ""),
  );
}

// A name written as a structured value ({"value":"…"}, seen on staging) reads
// as its text; anything else falls through to the note rules.
export function dealName(value: unknown): string {
  const wrapped = typeof value === "string" && /^\s*\{\s*"value"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(value);
  const parsed: unknown = wrapped ? JSON.parse(`"${wrapped[1]}"`) : null;
  const text = typeof parsed === "string" ? parsed.trim() : noteText(value);
  return text || "Untitled deal";
}

/**
 * The sentence a note value carries, or '' when it carries none. A string
 * that is one dict never paints as raw braces; braces it cannot read print as
 * written.
 */
export function noteText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(noteText).filter(Boolean).join("; ");
  if (typeof value === "object") {
    for (const key of NOTE_KEYS) {
      const inner = noteText(Reflect.get(value, key));
      if (inner) return inner;
    }
    return "";
  }
  const text = String(value).trim();
  if (/^\{[\s\S]*\}$/.test(text) && (text === "{}" || /^\{\s*['"]/.test(text))) return dictSentence(text) ?? text;
  if (/^\[\s*(?:\]$|[{'"][\s\S]*\]$)/.test(text)) return listSentence(text);
  return text;
}
