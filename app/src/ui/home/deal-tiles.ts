import { z } from "zod";
import type { HomeDeal, HomeDeals } from "../../../../shared/deals.ts";
import { DAY_MS } from "../../../../shared/plain-activity.ts";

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

const homeDeals = z.object({
  deals: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      owner: z.string(),
      phase: z.string().nullable(),
      next: z.object({ text: z.string(), due: z.string().nullable() }).nullable(),
      last: z.object({ text: z.string().nullable(), day: z.string() }).nullable(),
    }),
  ),
}) satisfies z.ZodType<HomeDeals>;

/** An open deal with its Local Deals column's label, or null when that board doesn't show it. */
export type HomeDealRow = HomeDeal & { stage: string | null };

export function parseHomeDeals(answer: unknown, columnLabel: (phase: string) => string | undefined): HomeDealRow[] {
  const read = homeDeals.safeParse(answer);
  if (!read.success) throw Error("Deals unavailable");
  return read.data.deals.map((deal) => ({
    ...deal,
    stage: deal.phase === null ? null : (columnLabel(deal.phase) ?? null),
  }));
}

export type DealGlance = Readonly<Pick<HomeDeal, "next" | "last"> & { stage: string }>;

export function dealContext(deals: readonly HomeDealRow[]): Readonly<Record<string, DealGlance>> {
  return Object.fromEntries(
    deals.flatMap(({ id, stage, next, last }): [string, DealGlance][] => (stage ? [[id, { stage, next, last }]] : [])),
  );
}
