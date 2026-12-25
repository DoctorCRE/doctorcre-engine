import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { repeatMark } from "../repeat-cadence.ts";
import { focusedItem } from "./boot-address.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { Block, day, Retry, refusedAs } from "./page-parts.tsx";
import { everything, type Here } from "./page-view.tsx";

const STEP = { open: "Next step", done: "Done", cancelled: "Cancelled", expired: "Expired" } as const;

type Shown = { title: string; text: string; detail: string; party: string | null };

async function read(
  api: RelationshipsClient,
  { kind, id }: NonNullable<ReturnType<typeof focusedItem>>,
  signal: AbortSignal,
): Promise<Shown> {
  if (kind === "step") {
    const { what, party, due, status, cadence } = await api.step(id, signal);
    const detail = [due ? `Due ${day(due)}` : "No due date", repeatMark(cadence)].filter(Boolean).join(" · ");
    return { title: STEP[status], text: what, detail, party: party?.id ?? null };
  }
  const { sentence, on, provenance } = await api.evidence(`contact:${id}`, signal);
  const detail = [on ? day(on) : "Date unknown", provenance].join(" · ");
  return { title: "Activity", text: sentence, detail, party: null };
}

/** The next step or activity a link named, above the record it belongs to. */
export function FocusedItem({ api, here: { search, kept, go } }: { api: RelationshipsClient; here: Here }) {
  const item = focusedItem(search);
  const heading = useRef<HTMLHeadingElement>(null);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...everything, "focused", item?.kind, item?.id],
    queryFn: ({ signal }) => {
      if (!item) throw new Error("No item to read");
      return read(api, item, signal);
    },
    enabled: item !== null,
  });
  const loaded = data !== undefined;
  // Back puts focus where it was.
  useEffect(() => {
    if (loaded && !kept) heading.current?.focus();
  }, [loaded, kept]);
  const party = data?.party;
  const placed = new URLSearchParams(search).has("node");
  useEffect(() => {
    if (item && party && !placed)
      go(`/relationships?${new URLSearchParams({ node: `party:${party}`, [item.kind]: item.id })}`, { replace: true });
  }, [item, party, placed, go]);
  if (!item) return null;
  if (!data)
    return error ? (
      <Block state="refused" title={`This ${item.kind === "step" ? "next step" : "activity"} didn’t load`}>
        <p>{error.message}</p>
        {refusedAs(error) === "not_found" || <Retry onAgain={() => void refetch()} busy={isFetching} />}
      </Block>
    ) : null;
  return (
    <section className="rmap-focused" aria-labelledby="rmapFocused">
      <h2 id="rmapFocused" ref={heading} tabIndex={-1}>
        {data.title}
      </h2>
      <p>{data.text}</p>
      <small>{data.detail}</small>
    </section>
  );
}
