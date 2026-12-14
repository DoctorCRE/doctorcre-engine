import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";
import {
  createLeadClient,
  type LeadClient,
  leadProfileHref,
  useLeadMutation,
  verticalLabels,
} from "../lead-management/client.ts";

const OUTREACH_QUERY_KEY = ["home-daily-outreach"] as const;
const defaultClient = createLeadClient();

type PrepareStore = Pick<Storage, "getItem" | "setItem">;
type Approval = { date: string; count: number; firstAt: string | null };

const centralDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const sendDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

function touchOneTiming({ date, firstAt }: Approval) {
  if (!firstAt || centralDate.format(new Date(firstAt)) === date) return "Touch 1 starts today through Outlook";
  return `Touch 1 goes out through Outlook in the next send window, ${sendDay.format(new Date(firstAt))}`;
}

// Home asks the Engine to draft at most once a session per day; a read-only session cannot draft and shows nothing.
async function todaysOutreach(client: LeadClient, store: PrepareStore, signal: AbortSignal) {
  const today = await client.dailyOutreach(signal);
  const asked = `doctorcre-daily-outreach:${today.date}`;
  if (today.state !== "unprepared" || store.getItem(asked)) return today;
  store.setItem(asked, "1");
  return client.prepareDailyOutreach().catch(() => today);
}

function Draft({ draft, busy, skip }: { draft: LeadDailyOutreach["drafts"][number]; busy: boolean; skip: () => void }) {
  const first = draft.touches[0];
  return (
    <li className="home-outreach-draft">
      <div className="home-outreach-who">
        <a className="home-outreach-name" href={leadProfileHref(draft.profile_id)}>
          {draft.name}
        </a>
        <span className="v2-row-meta">
          {verticalLabels[draft.vertical]}
          {draft.city && ` · ${draft.city}`} · {draft.sequence_name}
        </span>
        <span className="home-outreach-reason">{draft.reason}</span>
        {first && (
          <details className="home-outreach-preview">
            <summary>Preview Touch 1</summary>
            <p className="home-outreach-subject">{first.subject}</p>
            <p className="home-outreach-body">{first.body}</p>
          </details>
        )}
      </div>
      <button
        type="button"
        className="v2-btn v2-btn--quiet"
        disabled={busy}
        aria-label={`Skip ${draft.name}`}
        onClick={skip}
      >
        Skip
      </button>
    </li>
  );
}

/** Today's drafted lead emails, approved together with one tap. Hidden when nothing waits for approval. */
export function DailyOutreachCard({
  enabled,
  client = defaultClient,
  store,
}: {
  enabled: boolean;
  client?: LeadClient;
  store?: PrepareStore;
}) {
  const cache = useQueryClient();
  const read = useQuery({
    queryKey: OUTREACH_QUERY_KEY,
    queryFn: ({ signal }) => todaysOutreach(client, store ?? sessionStorage, signal),
    enabled,
  });
  const [approved, setApproved] = useState<Approval | null>(null);
  const { busy, error, run } = useLeadMutation();
  const batch = read.data;

  // A confirmation belongs to its day; the next day's read shows that day's batch.
  if (approved && approved.date === batch?.date)
    return (
      <section className="home-snapshot home-outreach" aria-label="Today’s outreach">
        <h2 className="home-outreach-title">Today’s outreach</h2>
        <p className="home-read-message" role="status">
          {approved.count} approved. {touchOneTiming(approved)}; Touch 2 and 3 follow automatically.
        </p>
        <a className="v2-btn v2-btn--quiet home-outreach-link" href="/leads?tab=campaigns">
          Follow campaigns
        </a>
      </section>
    );
  if (batch?.state !== "ready" || !batch.preview_fingerprint || !batch.drafts.length) return null;
  const { date } = batch;
  const fingerprint = batch.preview_fingerprint;
  const count = batch.drafts.length;

  const skip = (enrollmentId: string) =>
    void run(async () => cache.setQueryData(OUTREACH_QUERY_KEY, await client.skipDailyDraft(enrollmentId)));
  const approve = () =>
    void run(async () => {
      try {
        const result = await client.approveDailyOutreach(fingerprint);
        setApproved(
          "replayed" in result
            ? { date, count, firstAt: null }
            : { date, count: result.approved, firstAt: result.first_scheduled_at },
        );
      } catch (cause) {
        void read.refetch();
        throw cause;
      }
    });

  return (
    <section className="home-snapshot home-outreach" aria-label="Today’s outreach">
      <h2 className="home-outreach-title">
        Today’s outreach <span className="v2-count">({count} ready)</span>
      </h2>
      <ul className="home-outreach-list">
        {batch.drafts.map((draft) => (
          <Draft key={draft.enrollment_id} draft={draft} busy={busy} skip={() => skip(draft.enrollment_id)} />
        ))}
      </ul>
      {error && (
        <p className="home-read-message" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="v2-btn v2-btn--primary home-outreach-approve" disabled={busy} onClick={approve}>
        Approve &amp; send {count}
      </button>
    </section>
  );
}
