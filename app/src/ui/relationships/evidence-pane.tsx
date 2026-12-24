import { useQuery } from "@tanstack/react-query";
import type { Action, EvidenceId } from "../../../../shared/relationships-core-wire.ts";
import type { createRelationshipsClient } from "./client.ts";
import { Block, day, PARTNERS, Retry } from "./page-parts.tsx";

export type RelationshipsClient = ReturnType<typeof createRelationshipsClient>;

const TRUST = {
  observed: "Seen in a call, meeting or email",
  recorded: "Recorded",
  offered: "Offered",
  suggested: "Suggested. It counts for nothing until a partner confirms it.",
} as const;

/** Where one fact came from. */
export function EvidenceDetail({
  api,
  id,
  off,
  correct,
}: {
  api: RelationshipsClient;
  id: EvidenceId;
  off: string | null;
  /** Opens the correction, or null when this page cannot make it. */
  correct: (action: Action) => (() => void) | null;
}) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["relationships", "evidence", id],
    queryFn: ({ signal }) => api.evidence(id, signal),
  });
  const again = <Retry onAgain={() => void refetch()} busy={isFetching} />;
  if (!data)
    return error ? (
      <Block state="refused" title="This evidence didn’t load">
        <p>{error.message}</p>
        {again}
      </Block>
    ) : (
      <p role="status">Loading evidence…</p>
    );
  const corrections = data.corrections.flatMap((action) => {
    const open = correct(action);
    return open ? [{ action, open }] : [];
  });
  return (
    <article className="rmap-evidence-detail">
      {error && (
        <Block state="stale" title="This may be out of date">
          {again}
        </Block>
      )}
      <p className="rmap-sentence">{data.sentence}</p>
      <dl>
        <dt>Date</dt>
        <dd>{data.on ? day(data.on) : "Date unknown"}</dd>
        <dt>Source</dt>
        <dd>{data.provenance}</dd>
        {data.partner && (
          <>
            <dt>Partner</dt>
            <dd>{PARTNERS[data.partner]}</dd>
          </>
        )}
        <dt>Kind</dt>
        <dd>{TRUST[data.trust]}</dd>
      </dl>
      {data.disagreement && (
        <Block state="unknown" title="Records disagree">
          <p>{data.disagreement}</p>
        </Block>
      )}
      {corrections.map(({ action, open }) => (
        <div key={action.command} className="rmap-action">
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            disabled={Boolean(action.blocked ?? off)}
            onClick={open}
          >
            {action.label}
          </button>
          {(action.blocked ?? off) && <p>{action.blocked ?? off}</p>}
        </div>
      ))}
    </article>
  );
}
