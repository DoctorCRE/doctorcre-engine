// Made-up tours for the Tours tab spatial specs: no real client, property, address or person.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (offset: number) => new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);
const place = (index: number) => ({
  property_id: uuid(9950 + index),
  name: index % 3 ? `Example Medical Suite ${index + 1}` : null,
  address: `${100 + index * 10} Example Way, Sample City`,
});

const tourIds = Array.from({ length: 30 }, (_, index) => uuid(9900 + index));
const planned = (count: number) =>
  tourIds.slice(0, count).map((id, index) => ({ id, planned_on: day(index + 2), planned_start_time: "09:15" }));
const past = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: uuid(9940 + index),
    happened_at: `2026-11-${String(20 - index).padStart(2, "0")}T15:00:00Z`,
    properties: Array.from({ length: 3 + (index % 4) }, (_, stop) => {
      const { name, address } = place(index + stop);
      return { name, address };
    }),
  }));

export const emptyTours: Json = { tours: [], past_tours: [] };
export const sparseTours: Json = { tours: planned(1), past_tours: [] };
export const populatedTours: Json = { tours: planned(30), past_tours: past(12) };

/** One planned tour with a long stop list and long notes, so an opened row outgrows its pane. */
export const tourDetail = (id: string): Json => ({
  id,
  revision: 1,
  planned_on: day(2),
  planned_start_time: "09:15",
  notes: Array.from({ length: 6 }, (_, line) => `Example note line ${line + 1} about parking and suite access.`).join(
    "\n",
  ),
  stops: Array.from({ length: 10 }, (_, index) => place(index)),
  completed_activity_id: null,
  cancelled_at: null,
});

export const stopList: Json = {
  text: Array.from({ length: 10 }, (_, index) => `${index + 1}. ${place(index).address}`).join("\n"),
};

/** A published client website with more cards than the add-a-stop pane shows at once. */
export const clientWebsite: Json = {
  website: { slug: "example-site", revision: 1, published_at: "2026-12-01T16:00:00+00:00" },
  properties: Array.from({ length: 14 }, (_, index) => ({
    ...place(index),
    size_sf: 1200 + index * 150,
    rate: `$${24 + index}/SF`,
    photo_url: null,
    position: index + 1,
  })),
};

export const propertySearch: Json = {
  properties: Array.from({ length: 6 }, (_, index) => {
    const { property_id, name, address } = place(20 + index);
    return { id: property_id, name, address };
  }),
};
