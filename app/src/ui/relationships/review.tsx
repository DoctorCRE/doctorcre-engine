import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Claim, ReviewDecisionCommand } from "../../../../shared/relationships-review-wire.ts";
import type { ReviewProps } from "./client.ts";
import { Details, type Rows, SaveNotes, useSave } from "./handoff-parts.tsx";
import { Block, counted, day, PARTNERS, Retry, Sheet } from "./page-parts.tsx";

const SENTENCES: Readonly<Record<Claim["made_by"], (vendor: string, party: string) => string>> = {
  vendor: (vendor, party) => `${vendor} introduced us to ${party}`,
  team: (vendor, party) => `We introduced ${party} to ${vendor}`,
  client: (vendor, party) => `A client introduced ${party} to ${vendor}`,
};
const sentenceOf = ({ made_by, vendor, introduced_party }: Claim) =>
  SENTENCES[made_by](vendor.name, introduced_party.name);
const claimRows = (claim: Claim): Rows => ({
  Claim: sentenceOf(claim),
  Quote: `“${claim.quote}”`,
  Date: claim.on ? day(claim.on) : "Date unknown",
  Source: `Found in ${PARTNERS[claim.mailbox_partner]}’s mail`,
  ...(claim.deal && { Deal: claim.deal.name }),
  ...(claim.facts.length > 0 && { "On file": claim.facts.map(({ text }) => text).join("; ") }),
});

type Refused = { id: string; message: string };

function ClaimReview({
  api,
  claim,
  off,
  moving,
  refresh,
  onSkip,
  onRefused,
}: Omit<ReviewProps, "onClose"> & {
  claim: Claim;
  /** Whether the next claim is on its way. */
  moving: boolean;
  onSkip: () => void;
  onRefused: (refused: Refused | null) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const saving = useSave(claim, refresh, () => {});
  const { facts, busy, save } = saving;
  const waiting = busy || moving;
  const decide = (decision: ReviewDecisionCommand["decision"]) => {
    onRefused(null);
    void save({ decision }, (command) =>
      api.reviewClaim(facts.id, command).catch((error: Error) => {
        onRefused({ id: facts.id, message: error.message });
        throw error;
      }),
    );
  };
  const { Claim: sentence, ...rows } = claimRows(facts);
  return (
    <div className="rmap-evidence-detail">
      <h3 ref={heading} tabIndex={-1}>
        {sentence}
      </h3>
      <Details rows={rows} />
      <SaveNotes saving={saving} rowsOf={claimRows} off={off} refresh={refresh} />
      <fieldset aria-label="Decision">
        <div className="rmap-actions">
          <button
            type="button"
            className="v2-btn v2-btn--primary"
            disabled={waiting || off !== null}
            onClick={() => decide("confirm")}
          >
            Confirm
          </button>
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            disabled={waiting || off !== null}
            onClick={() => decide("dismiss")}
          >
            Dismiss
          </button>
          <button type="button" className="v2-btn v2-btn--quiet" disabled={waiting} onClick={onSkip}>
            Skip
          </button>
        </div>
      </fieldset>
    </div>
  );
}

/** Introductions found in either partner's mail, one at a time. */
export default function Review({ api, off, refresh, onClose }: ReviewProps) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: ["relationships", "claims", cursor],
    queryFn: ({ signal }) => api.claimReview(cursor, signal),
    placeholderData: keepPreviousData,
  });
  const again = <Retry onAgain={() => void refetch()} busy={isFetching} />;
  const claim = atEnd ? null : data?.item;
  const skip = () => {
    setRefused(null);
    if (data?.next_cursor) setCursor(data.next_cursor);
    else setAtEnd(true);
  };
  const restart = () => {
    setCursor(null);
    setAtEnd(false);
  };
  return (
    <Sheet title="To confirm" onClose={onClose}>
      <div className="rmap-evidence-detail">
        {!data && !error && <p role="status">Loading…</p>}
        {error && (
          <Block state={data ? "stale" : "refused"} title={data ? "This may be out of date" : "To confirm didn’t load"}>
            {!data && <p>{error.message}</p>}
            {again}
          </Block>
        )}
        {refused && refused.id !== claim?.id && (
          <Block state="refused" title="The last one may not have saved">
            <p>{refused.message}</p>
          </Block>
        )}
        {data && data.remaining > 0 && <p>{counted(data.remaining, "introduction")} to confirm</p>}
        {claim && (
          <ClaimReview
            key={claim.id}
            api={api}
            claim={claim}
            off={off ?? (error && "Reload this before you decide.")}
            moving={isPlaceholderData}
            refresh={refresh}
            onSkip={skip}
            onRefused={setRefused}
          />
        )}
        {claim === null && data && data.remaining === 0 && (
          <Block state="empty" title="Nothing waiting to confirm">
            <p>Introductions found in Joe’s or Dell’s mail appear here.</p>
          </Block>
        )}
        {claim === null && data && data.remaining > 0 && (
          <Block state="empty" title="You’ve seen them all">
            <p>The ones you skipped are still waiting.</p>
            <button type="button" className="v2-btn v2-btn--secondary" onClick={restart}>
              Start again
            </button>
          </Block>
        )}
      </div>
    </Sheet>
  );
}
