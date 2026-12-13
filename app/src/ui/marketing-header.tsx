import { words } from "./knowledge-values.tsx";
import type { MarketingPartner, MarketingQueue, Read, Sync, Week } from "./marketing.tsx";
import { platformLabels } from "./marketing-ads-model.ts";
import { postFocus, type QueueFocus } from "./marketing-calendar-model.ts";
import { centralTime, centralWeekday, dateLabel, percent } from "./marketing-display.tsx";
import { type Badge, BadgeView } from "./marketing-review.tsx";
import {
  mineStatus,
  type PartnerView,
  type SnapshotRow,
  syncFor,
  syncNoticeFor,
  teamSnapshot,
} from "./marketing-view.ts";

/** What a stats pull's last run means for the partner, in the words of the source it pulls from. */
export function syncBadge(source: Sync["source"], outcome: string | undefined, error?: string | null): Badge {
  const linkedin = source === "linkedin_chrome";
  switch (outcome) {
    case "ok":
      return { tone: "ok", label: "Current" };
    case "partial":
      return { tone: "warn", label: "Some stats missing" };
    case "needs_sign_in":
      return { tone: "warn", label: linkedin ? "Needs sign-in on office Mac" : "Needs Meta sign-in" };
    case "failed":
      if (linkedin && error === "chrome_js_disabled") return { tone: "warn", label: "Chrome setting off" };
      if (linkedin && error === "chrome_unavailable") return { tone: "danger", label: "Chrome unavailable" };
      if (linkedin && error === "chrome_timeout") return { tone: "danger", label: "Chrome timed out" };
      return { tone: "danger", label: linkedin ? "LinkedIn layout changed" : "Stats pull failed" };
    default:
      return { tone: "quiet", label: "No stats pulled yet" };
  }
}
const ranOn = (day: string, today: string) => (day === today ? "Ran today" : `Ran ${dateLabel(day, today)}`);
const when = (instant: string) => `${centralWeekday(instant)} ${centralTime(instant)}`;

export function syncLine(label: string, sync: Sync | null, today: string) {
  if (!sync) return `${label}: no run yet`;
  const day = dateLabel(sync.run_on, today);
  return sync.outcome === "ok" || sync.outcome === "partial"
    ? `${label}: ${day}`
    : `${label}: ${words(sync.outcome).toLowerCase()} ${day === "Today" ? "today" : `on ${day}`}`;
}

export function SyncNotice({
  syncs,
  partners,
  view,
}: {
  syncs: Sync[];
  partners: MarketingPartner[];
  view: PartnerView;
}) {
  const notice = syncNoticeFor({ syncs, partners, view });
  if (notice === "none" || view.kind === "all") return null;
  const owner = view.kind === "owner" ? partners.find(({ id }) => id === view.id) : undefined;
  const ownerId = owner?.id ?? partners.find((partner) => partner.is_self)?.id ?? null;
  const sync = syncFor({ syncs, source: "linkedin_chrome", ownerId });
  let message: string;
  if (notice === "needs_sign_in") {
    message = owner
      ? `${owner.name}'s LinkedIn sync needs a sign-in on the office Mac.`
      : "Sign in to LinkedIn in Chrome on the office Mac so your day-7 numbers keep syncing.";
  } else if (sync?.error === "chrome_js_disabled") {
    message = owner
      ? `${owner.name}'s LinkedIn sync needs Chrome's Allow JavaScript from Apple Events setting turned on on the office Mac.`
      : "Turn on View → Developer → Allow JavaScript from Apple Events in Chrome on the office Mac so your day-7 numbers keep syncing.";
  } else if (sync?.error === "chrome_unavailable" || sync?.error === "chrome_timeout") {
    const reason = sync.error === "chrome_timeout" ? "timed out" : "wasn't available";
    message = `Chrome ${reason} on the office Mac, so ${owner ? `${owner.name}'s` : "your"} LinkedIn stats pull stopped.`;
  } else {
    message = `LinkedIn changed its layout, so ${owner ? `${owner.name}'s` : "the"} LinkedIn stats pull stopped (${words(sync?.error).toLowerCase()}).`;
  }
  return (
    <p className="marketing-notice" role="status">
      {message}
    </p>
  );
}

/** The pane when no post is open: the week's three status counts, the next automatic post and the LinkedIn sync. */
export function WeekSummary({
  queue,
  partners,
  view,
  syncs,
  today,
  onPost,
}: {
  queue: MarketingQueue;
  partners: MarketingPartner[];
  view: PartnerView;
  syncs: Read<Sync[]>;
  today: string;
  onPost: (id: string) => void;
}) {
  const status = mineStatus({ posts: queue.posts, accounts: queue.accounts, now: new Date().toISOString() });
  const count = (focus: QueueFocus) => queue.posts.filter((post) => postFocus(post) === focus).length;
  const [needsApproval, approved, published] = [count("review"), count("approved"), count("published")];
  const next = status.next_auto_publish;
  const ownerId = view.kind === "owner" ? view.id : (partners.find((partner) => partner.is_self)?.id ?? null);
  const sync =
    syncs.state === "ready" && ownerId ? syncFor({ syncs: syncs.data, source: "linkedin_chrome", ownerId }) : null;
  const linkedinBadge = syncs.state === "ready" ? syncBadge("linkedin_chrome", sync?.outcome, sync?.error) : undefined;
  return (
    <section className="v2-pane marketing-summary" aria-label="This week">
      <div className="v2-pane-body">
        <p className="v2-pane-eyebrow">This week</p>
        <h2 className="v2-pane-title">
          {needsApproval > 0
            ? `${needsApproval} ${needsApproval === 1 ? "post needs" : "posts need"} approval`
            : approved + published > 0
              ? "All posts approved"
              : "No posts need approval"}
        </h2>
        <dl className="v2-pane-facts marketing-facts">
          <dt>Needs approval</dt>
          <dd>{needsApproval}</dd>
          <dt>Approved</dt>
          <dd>{approved}</dd>
          <dt>Published</dt>
          <dd>{published}</dd>
          <dt>Accounts posting</dt>
          <dd>
            {status.accounts_with_posts} of {status.accounts_total}
          </dd>
          <dt>Next automatic post</dt>
          <dd>
            {next ? (
              <button className="v2-btn v2-btn--ghost" type="button" onClick={() => onPost(next.id)}>
                {when(next.scheduled_at)} · {platformLabels[next.platform] ?? words(next.platform)} ·{" "}
                {next.account_handle}
              </button>
            ) : (
              "Nothing scheduled"
            )}
          </dd>
          {ownerId && (
            <>
              <dt>LinkedIn sync</dt>
              <dd className="marketing-badges">
                {linkedinBadge ? <BadgeView badge={linkedinBadge} /> : "Checking"}
                {sync && <span className="marketing-muted">{ranOn(sync.run_on, today)}</span>}
              </dd>
            </>
          )}
        </dl>
      </div>
    </section>
  );
}

function day7Line(row: SnapshotRow) {
  const best = row.best_engagement_per_view === null ? "" : ` · best ${percent(row.best_engagement_per_view)}`;
  return `${row.day_7_measured} measured · ${row.day_7_missing} missing${best}`;
}

export function TeamSnapshot({
  queue,
  syncs,
  day7Accounts,
  today,
}: {
  queue: MarketingQueue;
  syncs: Sync[];
  day7Accounts: Week["day_7"]["accounts"];
  today: string;
}) {
  const rows = teamSnapshot({ ...queue, syncs, day_7_accounts: day7Accounts, now: new Date().toISOString() });
  const office = syncFor({ syncs, source: "linkedin_chrome", ownerId: null });
  const columns = [
    "Owner",
    "Needs approval",
    "Approved",
    "Published",
    "Next auto-publish",
    "Accounts posting",
    "LinkedIn sync",
    "Day 7",
  ];
  return (
    <section className="marketing-snapshot" aria-label="Team snapshot">
      <div className="marketing-snapshot-head">
        <h2>Team snapshot</h2>
        <p className="marketing-muted">
          {syncLine("Meta sync", syncFor({ syncs, source: "meta_insights", ownerId: null }), today)}
        </p>
        {office && <p className="marketing-muted">{syncLine("Office Mac sync (no partner)", office, today)}</p>}
      </div>
      <div className="marketing-snapshot-body">
        <table className="marketing-table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const badge =
                row.linkedin_sync === null
                  ? null
                  : syncBadge("linkedin_chrome", row.linkedin_sync, row.linkedin_sync_error);
              const cells = [
                String(row.awaiting_approval),
                String(row.approved),
                String(row.published),
                row.next_auto_publish_at ? when(row.next_auto_publish_at) : "Nothing scheduled",
                `${row.accounts_with_posts} of ${row.accounts_total}`,
              ];
              return (
                <tr key={row.owner_id}>
                  <th scope="row" data-label={columns[0]}>
                    {row.name}
                    {row.is_self && <span className="marketing-muted"> (you)</span>}
                  </th>
                  {cells.map((cell, index) => (
                    <td key={columns[index + 1]} data-label={columns[index + 1]}>
                      {cell}
                    </td>
                  ))}
                  <td data-label={columns[6]}>
                    {badge ? <BadgeView badge={badge} /> : <span className="marketing-muted">Shared account</span>}
                  </td>
                  <td data-label={columns[7]}>{day7Line(row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
