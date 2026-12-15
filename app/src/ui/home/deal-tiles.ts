import { activityDay, DAY_MS } from "../../../../shared/plain-activity.ts";

const isDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

export type CriticalDate = Readonly<{
  id: string;
  dealId: string;
  dealName: string;
  kind: string;
  day: string;
  owner?: string;
}>;

/** Confirmed dates from Calendar, including legacy rows that omit status. */
export function parseCriticalDates(answer: unknown): CriticalDate[] {
  if (
    !record(answer) ||
    answer.schema_version !== "calendar-critical-dates.v1" ||
    !Array.isArray(answer.critical_dates)
  )
    throw Error("Coming up unavailable");
  return answer.critical_dates.flatMap((row: unknown) => {
    if (
      !record(row) ||
      !text(row.id) ||
      !text(row.deal_id) ||
      !text(row.deal_name) ||
      !text(row.kind) ||
      !isDay(row.due_on) ||
      typeof row.done !== "boolean"
    )
      throw Error("Coming up unavailable");
    return row.done || (row.status !== undefined && row.status !== "confirmed")
      ? []
      : [
          {
            id: row.id,
            dealId: row.deal_id,
            dealName: row.deal_name,
            kind: row.kind,
            day: row.due_on,
            ...(text(row.owner) && { owner: row.owner }),
          },
        ];
  });
}

/** Dates from `today` through 14 days later, soonest first; a passed date needs nothing from anyone. */
export function comingUp(dates: readonly CriticalDate[], today: string, viewer?: string | null): CriticalDate[] {
  const last = addDays(today, 14);
  return dates
    .filter(({ day }) => day >= today && day <= last)
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        (viewer ? Number(b.owner === viewer) - Number(a.owner === viewer) : 0) ||
        a.kind.localeCompare(b.kind) ||
        a.dealName.localeCompare(b.dealName),
    );
}

type BoardDeal = {
  id: string;
  open_actions?: unknown;
  last_step?: unknown;
  last_touch?: unknown;
};
/** The Deals board's own rules, which Home loads from the board's modules at run time. */
export type BoardRules = {
  localDeals: (deals: unknown[]) => BoardDeal[];
  groupByColumn: (deals: BoardDeal[]) => {
    columns: { label: string; deals: BoardDeal[] }[];
  };
};

export type DealGlance = Readonly<{
  stage: string;
  next: { text: string; due: string | null } | null;
  last: { text: string | null; day: string | null } | null;
}>;

function nextStep(actions: unknown): DealGlance["next"] {
  if (!Array.isArray(actions)) return null;
  for (const action of actions) {
    if (!record(action) || !text(action.description)) continue;
    return { text: action.description.trim(), due: isDay(action.due_on) ? action.due_on : null };
  }
  return null;
}

function lastContact({ last_step, last_touch }: BoardDeal): DealGlance["last"] {
  if (
    record(last_step) &&
    text(last_step.summary) &&
    text(last_step.occurred_at) &&
    isDay(last_step.occurred_at.slice(0, 10)) &&
    Number.isFinite(Date.parse(last_step.occurred_at))
  ) {
    return { text: last_step.summary.trim(), day: activityDay(last_step.occurred_at) };
  }
  return isDay(last_touch) ? { text: null, day: last_touch } : null;
}

export function dealContext(board: unknown, rules: BoardRules): Readonly<Record<string, DealGlance>> {
  if (!record(board) || !Array.isArray(board.deals)) throw Error("Deals unavailable");
  const { columns } = rules.groupByColumn(rules.localDeals(board.deals));
  return Object.fromEntries<DealGlance>(
    columns.flatMap(({ label, deals }) =>
      deals.map((deal) => [deal.id, { stage: label, next: nextStep(deal.open_actions), last: lastContact(deal) }]),
    ),
  );
}
