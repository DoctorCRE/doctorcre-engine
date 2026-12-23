import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { DocLinkRequest } from "../doc-link.ts";
import { HomeActions } from "./actions.tsx";
import { readCoveredDashboard, type TakeRequest, takeCoveredStep } from "./dashboard-read.ts";
import type { DraftEdits } from "./draft-edits.ts";
import { draftReference } from "./engine-review.ts";
import { errorMessage, isWaitingCard, markHomeReady, queryKey } from "./home-inbox-helpers.ts";
import { snoozeLabel } from "./home-move-facts.ts";
import type { CoveredCard, InboxClient } from "./inbox.tsx";
import { ReviewCard, reviewDispositionLabel } from "./review-card.tsx";
import { CardTile, cardKey, day, HomeGrid, repeatsTitle } from "./sections.tsx";

/** A hyphenated word is one word, so a one-line cut never ends inside it. */
export function keepWordsWhole(title: string): ReactNode {
  let at = 0;
  return title.split(/(\S+-\S+)/).map((part, index) => {
    const key = at;
    at += part.length;
    return index % 2 ? (
      <span key={key} className="home-whole-word">
        {part}
      </span>
    ) : (
      part
    );
  });
}

export function CoveredHome({
  search,
  itemId,
  returnHome,
}: {
  search: string;
  itemId: string | null;
  returnHome: () => void;
}) {
  const cache = useQueryClient();
  const covered = useQuery({
    queryKey: ["covered-home", itemId],
    queryFn: ({ signal }) => readCoveredDashboard(signal, itemId),
    gcTime: 0,
    staleTime: 0,
  });
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<TakeRequest | null>(null);
  const [notice, setNotice] = useState<{ text: string; conflict?: true } | null>(null);
  const ready = !covered.isPending;
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (ready && host) markHomeReady(host);
  }, [ready]);

  async function take(request: TakeRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const refusal = await takeCoveredStep(request);
      setPending(null);
      if (!refusal) void cache.invalidateQueries({ queryKey });
      await covered.refetch();
      setNotice(refusal ? { text: refusal, conflict: true } : { text: "Step moved to your Home." });
    } catch (error) {
      setPending(request);
      setNotice({ text: errorMessage(error), conflict: true });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function row(card: CoveredCard) {
    const exact = new URLSearchParams(search);
    exact.set("card", card.item_id);
    return (
      <article className="inbox-row" key={cardKey(card)}>
        <div className="inbox-copy">
          <h3>
            {itemId ? (
              card.title
            ) : (
              <Link to={`?${exact}`} replace>
                {card.title}
              </Link>
            )}
          </h3>
          {card.waiting_reason && <p className="inbox-why">{card.waiting_reason}</p>}
          {!repeatsTitle(card.title, card.presentation?.why) && <p className="inbox-why">{card.presentation?.why}</p>}
          {card.takeable.map((step) => {
            const record = step.record_name ?? (step.action_id === card.action_id ? card.context_label : null);
            return (
              <div className="home-covered-step" key={step.action_id}>
                {record && <span>{record}</span>}
                <button
                  type="button"
                  aria-label={record ? `Take this for ${record}` : undefined}
                  disabled={saving || !!pending || covered.isError || covered.isFetching}
                  onClick={() => void take({ step, idempotencyKey: crypto.randomUUID() })}
                >
                  Take this
                </button>
              </div>
            );
          })}
        </div>
      </article>
    );
  }

  const data = covered.data;
  const all = new URLSearchParams(search);
  all.delete("card");
  return (
    <section className="home-inbox home-covered" aria-label="Covered Home">
      <HomeActions today={day(new Date())} />
      <header className="home-cover-toolbar">
        <h2>{data ? `Covering ${data.partner}’s shared work` : "Covered Home"}</h2>
        <button type="button" disabled={saving} onClick={returnHome}>
          Return to my Home
        </button>
      </header>
      {itemId && (
        <Link to={`?${all}`} replace>
          Back to shared work
        </Link>
      )}
      {notice && (
        <div role={notice.conflict ? "alert" : "status"} className="home-cover-notice">
          <p>{notice.text}</p>
          {pending && (
            <button type="button" disabled={saving} onClick={() => void take(pending)}>
              Retry same request
            </button>
          )}
        </div>
      )}
      {covered.isPending && <p role="status">Loading shared work…</p>}
      {covered.isError && (
        <p role="alert">
          Shared work could not be loaded.{" "}
          <button type="button" disabled={covered.isFetching || saving} onClick={() => void covered.refetch()}>
            Retry
          </button>
        </p>
      )}
      {data?.missing && <p role="status">This shared step is unavailable.</p>}
      {data && !data.missing && !data.reminders.length && !data.waiting.length && (
        <p role="status">No shared steps to cover.</p>
      )}
      {data && (
        <HomeGrid snapshot={data}>
          <div className="home-column">
            <CardTile
              title="Reminders"
              rows={data.reminders}
              count={data.reminders.length}
              current={itemId ?? undefined}
              grouped
              row={row}
            />
          </div>
          <div className="home-column">
            <CardTile
              title="In motion and waiting"
              rows={data.waiting}
              count={data.waiting.length}
              current={itemId ?? undefined}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
    </section>
  );
}

/** The review a ranked row links to, opened in the Home pane with its own decisions. */
export function PaneReview({
  itemId,
  exact,
  client,
  docLinkRequest,
  drafts,
  readOnly,
  finish,
}: {
  itemId: string;
  exact: boolean;
  client: InboxClient["linkedReview"];
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  readOnly: boolean;
  finish: () => void;
}) {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["home-linked-review", itemId, exact],
    queryFn: ({ signal }) => client.read(itemId, signal, exact),
  });
  if (!data) return <p role="status">{isPending ? "Loading review…" : "This review is unavailable."}</p>;
  if (data.state === "deal")
    return (
      <a className="v2-btn v2-btn--secondary" href={data.href}>
        Open proposal in Deals
      </a>
    );
  if (data.state !== "active")
    return <p role="status">{reviewDispositionLabel(data.state, itemId.startsWith("reply_draft:"))}</p>;
  return (
    <ReviewCard
      key={draftReference(data.item)?.id ?? data.item.item_id}
      item={data.item}
      embedded
      docLinkRequest={docLinkRequest}
      readOnly={readOnly || isWaitingCard(data.item)}
      allowScheduleActions={true}
      client={client.client}
      drafts={drafts}
      confirmed={() => void refetch()}
      close={finish}
    />
  );
}

export function LinkedReview({
  itemId,
  client,
  docLinkRequest,
  drafts,
  exact,
}: {
  itemId: string;
  client: InboxClient["linkedReview"];
  exact: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
}) {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["home-linked-review", itemId, exact],
    queryFn: ({ signal }) => client.read(itemId, signal, exact),
  });

  useEffect(() => {
    if (data?.state === "deal") location.replace(data.href);
    else if (data && data.state !== "active" && itemId.startsWith("reply_draft:")) {
      const id = itemId.slice("reply_draft:".length).toLowerCase();
      if (!drafts.decisionReplies.has(id)) drafts.engine.write(id, null);
    }
  }, [data, drafts, itemId]);

  if (!data)
    return (
      <>
        <p role="status">{isPending ? "Loading review…" : "This review is unavailable."}</p>
        <a href="/">Back to Home</a>
      </>
    );

  if (data.state === "deal") return <a href={data.href}>Open proposal in Deals</a>;

  if (data.state !== "active")
    return (
      <>
        <p role="status">{reviewDispositionLabel(data.state, itemId.startsWith("reply_draft:"))}</p>
        {data.reason && <p>{data.reason}</p>}
        <a href="/">Back to Home</a>
      </>
    );

  const waiting = isWaitingCard(data.item);
  return (
    <>
      <h1>{data.item.title}</h1>
      {waiting && (
        <>
          <p role="status">{snoozeLabel(data.item) ?? data.item.waiting_reason}</p>
          <a href="/">Back to Home</a>
        </>
      )}
      <ReviewCard
        key={draftReference(data.item)?.id ?? data.item.item_id}
        item={data.item}
        docLinkRequest={docLinkRequest}
        readOnly={waiting}
        allowScheduleActions={true}
        client={client.client}
        drafts={drafts}
        confirmed={() => void refetch()}
        close={() => location.assign("/")}
      />
    </>
  );
}
