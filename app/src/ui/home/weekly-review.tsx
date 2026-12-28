import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { OpportunityPractice } from "../../../../shared/opportunities.ts";
import { shortDay } from "../../../../shared/plain-activity.ts";
import { publicInsightUrl } from "../../../../shared/record-insight.ts";
import { businessDay } from "../js/business-date.ts";
import { contactLabel, createOpportunityClient, timingLabel, useLeadRead } from "../lead-management/client.ts";
import { RecordInsightBlock } from "../record-insight.tsx";

const defaultClient = createOpportunityClient();

function insightCitesLatestChange({ insight, changes: [change] }: OpportunityPractice): boolean {
  if (!insight || !change) return false;
  const { kind, source_id, evidence } = insight;
  if (change.id === source_id) return true;
  if (kind === "warm_reply") return change.kind === "response";
  // Practice changes are identified by story fingerprint, so only the source URL ties one to its Radar item.
  return (
    change.kind === "practice_change" &&
    "radar_item_id" in evidence &&
    publicInsightUrl(change.href) === publicInsightUrl(evidence.source_url)
  );
}

const listScroller = (list: Element | null) => list?.closest("dialog .v2-pane-body, .home-focus");

export function WeeklyReview({
  client = defaultClient,
  selectFollowUp,
  rememberSelection,
}: {
  client?: typeof defaultClient;
  selectFollowUp: (stepId: string) => void;
  rememberSelection?: () => void;
}) {
  const read = useCallback((signal: AbortSignal) => client.week(signal), [client]);
  const { state, refresh } = useLeadRead(read);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const ready = state.kind === "ready";
  useLayoutEffect(() => {
    const scroller = listScroller(root.current);
    if (!ready || !scroller) return;
    const { weeklyScroll, ...entry } = history.state ?? {};
    if (weeklyScroll === undefined) return;
    scroller.scrollTop = weeklyScroll;
    history.replaceState(entry, "");
  }, [ready]);
  function rememberPlace() {
    rememberSelection?.();
    history.replaceState({ ...history.state, weeklyScroll: listScroller(root.current)?.scrollTop }, "");
  }
  async function mark(row: OpportunityPractice, week: string) {
    setPending(row.id);
    setError("");
    try {
      await client.reviewWeek(row, week);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The review could not be saved.");
    } finally {
      refresh();
      setPending(undefined);
    }
  }
  if (state.kind === "loading") return <p role="status">Loading weekly opportunities…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        Weekly opportunities are unavailable.{" "}
        <button type="button" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  const { practices, check_ins = [], follow_ups, replies, prepared, unavailable, week_of } = state.data;
  return (
    <div ref={root} className="home-weekly-review">
      <h3>Practices to review</h3>
      {error && <p role="alert">{error}</p>}
      {unavailable.includes("practices") ? (
        <p role="alert">Ranked practices are unavailable.</p>
      ) : practices.length ? (
        <ul className="home-weekly-list">
          {practices.map((practice) => (
            <li key={practice.id}>
              <a
                href={practice.href}
                onClick={(event) => {
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) rememberPlace();
                }}
              >
                {practice.name}
              </a>
              <span>
                {timingLabel[practice.timing.band]} · {contactLabel[practice.contact]}
              </span>
              {practice.changes[0] && !insightCitesLatestChange(practice) && <span>{practice.changes[0].text}</span>}
              {practice.insight && <RecordInsightBlock insight={practice.insight} />}
              {practice.review?.reviewer && <span>Reviewed by {practice.review.reviewer}</span>}
              {practice.review && (!practice.review.reviewer || practice.review.own) && (
                <button type="button" disabled={pending !== undefined} onClick={() => void mark(practice, week_of)}>
                  {practice.review.own ? "Undo" : "Mark reviewed"}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No practices to review this week.</p>
      )}
      {unavailable.includes("check_ins") ? (
        <p role="alert">Check-ins are unavailable.</p>
      ) : (
        check_ins.length > 0 && (
          <section>
            <h3>Check-ins due</h3>
            <ul className="home-weekly-list">
              {check_ins.map((item) => (
                <li key={item.id}>
                  <a className="v2-row" href={item.href}>
                    {item.name}
                  </a>
                  <span>{item.reason}</span>
                  {item.last_contact_on && (
                    <span>
                      Last contact{" "}
                      <time dateTime={item.last_contact_on}>{shortDay(item.last_contact_on, businessDay())}</time>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      )}
      <div className="home-weekly-sections">
        <section>
          <h3>Follow-ups</h3>
          {unavailable.includes("follow_ups") ? (
            <p role="alert">Follow-ups are unavailable.</p>
          ) : follow_ups.length ? (
            follow_ups.map((step) => (
              <div key={step.step_id}>
                <button type="button" onClick={() => selectFollowUp(step.step_id)}>
                  {step.name} · Follow up
                </button>
                {step.early && <p>{step.early.label}</p>}
                {step.research_only && <p>Do not contact · Research only</p>}
              </div>
            ))
          ) : (
            <p>No follow-ups to review.</p>
          )}
        </section>
        {(unavailable.includes("prepared") || prepared.length > 0) && (
          <section className="home-weekly-links">
            <h3>Offers ready</h3>
            {unavailable.includes("prepared") ? (
              <p role="alert">Prepared work is unavailable.</p>
            ) : (
              prepared.map((item) => (
                <a key={item.id} href={item.href}>
                  {item.name} · Review draft
                </a>
              ))
            )}
          </section>
        )}
        <section className="home-weekly-links">
          <h3>Replies</h3>
          {unavailable.includes("replies") ? (
            <p role="alert">Replies are unavailable.</p>
          ) : replies.length ? (
            replies.map((reply) => (
              <a key={reply.id} href={reply.href}>
                {reply.name} · {reply.on}
              </a>
            ))
          ) : (
            <p>No replies to review.</p>
          )}
        </section>
        <section>
          <a href="/leads?tab=campaigns#campaign-scorecard">See what paid off</a>
        </section>
        <section>
          <a href="/leads?coverage=1">Open territory map</a>
        </section>
      </div>
    </div>
  );
}
