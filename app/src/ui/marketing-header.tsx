import { words } from "./knowledge-values.tsx";
import {
  centralTime,
  centralWeekday,
  dateLabel,
  type MarketingPartner,
  type MarketingQueue,
  percent,
  platformLabels,
  type Read,
  type Sync,
  type Week,
} from "./marketing.tsx";
import { type Badge, BadgeView } from "./marketing-review.tsx";
import {
  mineStatus,
  type PartnerView,
  type SnapshotRow,
  syncFor,
  syncNoticeFor,
  teamSnapshot,
} from "./marketing-view.ts";

const syncBadges: Record<string, Badge> = {
  ok: { tone: "ok", label: "Current" },
  partial: { tone: "warn", label: "Partial" },
  needs_sign_in: { tone: "warn", label: "Needs sign-in" },
  failed: { tone: "danger", label: "Page changed" },
  no_run: { tone: "quiet", label: "No run yet" },
};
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
  return (
    <p className="marketing-notice" role="status">
      {notice === "needs_sign_in"
        ? owner
          ? `${owner.name}'s LinkedIn sync needs a sign-in on the office Mac.`
          : "Sign in to LinkedIn in Chrome on the office Mac so your day-7 numbers keep syncing."
        : `LinkedIn's page changed, so ${owner ? `${owner.name}'s` : "the"} Chrome sync stopped (${words(sync?.error).toLowerCase()}).`}
    </p>
  );
}

function Cell({
  label,
  value,
  detail,
  tone,
  onClick,
}: {
  label: string;
  value: string;
  detail: string;
  tone?: Badge["tone"] | undefined;
  onClick: () => void;
}) {
  return (
    <button type="button" className="marketing-cell" onClick={onClick}>
      <span className="marketing-cell-label">{label}</span>
      <span className="marketing-cell-value" data-tone={tone}>
        {value}
      </span>
      <span className="marketing-cell-detail">{detail}</span>
    </button>
  );
}

export function StatusStrip({
  queue,
  partners,
  syncs,
  today,
  onApprovals,
  onPost,
  onSync,
  onCoverage,
}: {
  queue: MarketingQueue;
  partners: MarketingPartner[];
  syncs: Read<Sync[]>;
  today: string;
  onApprovals: () => void;
  onPost: (id: string) => void;
  onSync: () => void;
  onCoverage: () => void;
}) {
  const status = mineStatus({ posts: queue.posts, accounts: queue.accounts, now: new Date().toISOString() });
  const next = status.next_auto_publish;
  const self = partners.find((partner) => partner.is_self);
  const sync =
    syncs.state === "ready" && self
      ? syncFor({ syncs: syncs.data, source: "linkedin_chrome", ownerId: self.id })
      : null;
  const syncValue =
    syncs.state === "loading"
      ? "Checking"
      : syncs.state === "failed"
        ? "Unavailable"
        : (syncBadges[sync?.outcome ?? "no_run"]?.label ?? words(sync?.outcome));
  const syncTone = syncs.state === "ready" ? syncBadges[sync?.outcome ?? "no_run"]?.tone : undefined;
  return (
    <section className="marketing-strip" aria-label="Your status">
      <Cell
        label="Awaiting your approval"
        value={String(status.awaiting_approval)}
        detail="drafted this week"
        onClick={onApprovals}
      />
      <Cell
        label="Next auto-publish"
        value={next ? when(next.scheduled_at) : "Nothing scheduled"}
        detail={
          next ? `${platformLabels[next.platform] ?? words(next.platform)} · ${next.account_handle}` : "this week"
        }
        onClick={() => (next ? onPost(next.id) : onCoverage())}
      />
      <Cell
        label="Your LinkedIn sync"
        value={syncValue}
        detail={sync ? ranOn(sync.run_on, today) : "LinkedIn day 7"}
        tone={syncTone}
        onClick={onSync}
      />
      <Cell
        label="Posting coverage"
        value={`${status.accounts_with_posts} of ${status.accounts_total}`}
        detail="accounts have a post this week"
        onClick={onCoverage}
      />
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
    "Awaiting approval",
    "Scheduled",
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
      <div className="marketing-pane">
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
              const badge = row.linkedin_sync === null ? null : (syncBadges[row.linkedin_sync] ?? syncBadges.no_run);
              const cells = [
                String(row.awaiting_approval),
                String(row.scheduled),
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
