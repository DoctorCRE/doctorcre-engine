// Made-up closing anniversaries for the Closing anniversaries spatial spec: a full window, a sparse one and none.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (offset: number) => new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);

const row = (index: number, client: string, deal: string): Json => ({
  client_id: uuid(9300 + index),
  client_name: client,
  deal_id: uuid(9400 + index),
  deal_name: deal,
  closed_on: `${2020 + (index % 5)}-${day(index).slice(5)}`,
  anniversary_on: day(index),
  days_until: index,
  years: 6 - (index % 5),
});

/** The engine's most rows in one window, with a few long names that must wrap rather than widen the page. */
export const fullAnniversaries: Json[] = Array.from({ length: 20 }, (_, index) =>
  index % 7 === 3
    ? row(
        index,
        `Example Northside Family Dental and Orthodontic Partners Group ${index + 1}`,
        `Example Medical Office Building Suite ${index + 100} Second Floor Expansion and Renewal`,
      )
    : row(index, `Example Client ${index + 1}`, `Example Office ${index + 1}`),
);

export const sparseAnniversaries: Json[] = fullAnniversaries.slice(0, 3);

export const nextAnniversary: Json = { next_anniversary_on: "2027-03-04" };
