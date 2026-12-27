import { type ReactNode, useState } from "react";
import { words } from "./knowledge-values.tsx";
import type { Api, LinkedInPost, MarketingQueue, Read, Sync } from "./marketing.tsx";
import { centralDay } from "./marketing-display.tsx";
import { partnerLabel, syncLine } from "./marketing-header.tsx";
import { type PartnerView, syncFor } from "./marketing-view.ts";

const metrics = ["views", "reactions", "comments", "shares", "clicks", "follows"] as const;
type Metric = (typeof metrics)[number];
const reasons = { not_shown: "Not shown on LinkedIn", not_available: "Not available" };
type Entry = { value: string; reason: string };
const refusals: Record<string, string> = {
  before_day_7: "This post is not at day 7 yet.",
  metrics_incomplete: "Every number needs a value or a reason.",
  not_your_account: "Only the account owner can log these numbers.",
  not_sent: "Not sent. Check the connection and try again.",
};

const missingDay7 = (post: LinkedInPost) => !post.day_7_complete && !post.has_hand_entry;
const shownReading = (reading: LinkedInPost["readings"][number] | undefined) =>
  reading?.value != null
    ? reading.value.toLocaleString("en-US")
    : reading?.not_measured_reason
      ? words(reading.not_measured_reason)
      : "Missing";

function Readings({ post }: { post: LinkedInPost }) {
  return (
    <dl className="marketing-readings">
      {metrics.map((metric) => (
        <div key={metric}>
          <dt>{words(metric)}</dt>
          <dd>{shownReading(post.readings.find((reading) => reading.metric === metric))}</dd>
        </div>
      ))}
    </dl>
  );
}

function NumbersForm({ post, api, done }: { post: LinkedInPost; api: Api; done: (message: string) => void }) {
  const [entries, setEntries] = useState<Record<Metric, Entry>>(() => {
    const entry = (metric: Metric): Entry => {
      const reading = post.readings.find((row) => row.metric === metric);
      return { value: reading?.value == null ? "" : String(reading.value), reason: "" };
    };
    return {
      views: entry("views"),
      reactions: entry("reactions"),
      comments: entry("comments"),
      shares: entry("shares"),
      clicks: entry("clicks"),
      follows: entry("follows"),
    };
  });
  const [blank, setBlank] = useState<Metric[]>([]);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (metric: Metric, entry: Partial<Entry>) => {
    setEntries({ ...entries, [metric]: { ...entries[metric], ...entry } });
    setBlank(blank.filter((row) => row !== metric));
  };
  const id = (metric: Metric, part: string) => `day7-${post.post_id}-${metric}-${part}`;

  return (
    <form
      className="marketing-numbers"
      aria-label={`Day-7 numbers for ${post.account_handle}`}
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        const unfilled = metrics.filter(
          (metric) => !/^\d+$/.test(entries[metric].value.trim()) && !entries[metric].reason,
        );
        setBlank(unfilled);
        if (unfilled.length) {
          setProblem(
            `Enter a whole number or choose a reason for ${unfilled.map((metric) => words(metric).toLowerCase()).join(", ")}.`,
          );
          return;
        }
        setProblem("");
        setBusy(true);
        const readings = Object.fromEntries(
          metrics.map((metric) => {
            const { value, reason } = entries[metric];
            return [metric, /^\d+$/.test(value.trim()) ? Number(value) : { not_measured_reason: reason }];
          }),
        );
        const result = await api.save(
          `/api/engine/marketing/posts/${encodeURIComponent(post.post_id)}/day-7-readings`,
          {
            readings,
          },
        );
        setBusy(false);
        if (result.ok) return done("Day-7 numbers saved.");
        if (result.error === "already_entered") return done("These numbers were already logged.");
        setProblem(refusals[result.error] ?? "Not saved. Try again.");
      }}
    >
      {metrics.map((metric) => (
        <fieldset key={metric} className="marketing-metric">
          <legend>{words(metric)}</legend>
          <label htmlFor={id(metric, "value")} className="sr-only">
            {words(metric)} number
          </label>
          <input
            id={id(metric, "value")}
            inputMode="numeric"
            pattern="[0-9]*"
            value={entries[metric].value}
            aria-invalid={blank.includes(metric)}
            disabled={Boolean(entries[metric].reason)}
            onChange={(event) => set(metric, { value: event.target.value })}
          />
          <label htmlFor={id(metric, "reason")} className="sr-only">
            {words(metric)} not measured reason
          </label>
          <select
            id={id(metric, "reason")}
            value={entries[metric].reason}
            aria-invalid={blank.includes(metric)}
            onChange={(event) => set(metric, { reason: event.target.value, value: "" })}
          >
            <option value="">Measured</option>
            {Object.entries(reasons).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </fieldset>
      ))}
      {problem && (
        <p className="marketing-feedback" role="alert">
          {problem}
        </p>
      )}
      <div className="marketing-actions">
        <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy}>
          Save numbers
        </button>
      </div>
    </form>
  );
}

function PostRow({
  post,
  api,
  allPartners,
  onSaved,
}: {
  post: LinkedInPost;
  api: Api;
  allPartners: boolean;
  onSaved: (message: string) => void;
}) {
  const [correcting, setCorrecting] = useState(false);
  const missing = missingDay7(post);
  const canEnter = !allPartners && post.can_review && !post.has_hand_entry;
  const title = post.owner.slug === null ? post.account_handle : `LinkedIn · ${partnerLabel(post.owner)}`;
  return (
    <li className="marketing-linkedin-post">
      <p className="marketing-row-title">
        {title} · published {centralDay(post.published_at)}
        {allPartners && post.owner.slug === null && <span className="marketing-owner">{post.owner.name}</span>}
      </p>
      <p className="marketing-row-text">{post.text_preview}</p>
      {post.has_hand_entry && <p className="marketing-muted">Logged by hand</p>}
      {!(missing && canEnter) && <Readings post={post} />}
      {missing && !post.can_review && (
        <p className="marketing-muted">Waiting on {partnerLabel(post.owner)}'s numbers.</p>
      )}
      {canEnter && !missing && (
        <button
          className="v2-btn v2-btn--quiet"
          type="button"
          aria-expanded={correcting}
          onClick={() => setCorrecting(!correcting)}
        >
          Correct numbers
        </button>
      )}
      {canEnter && (missing || correcting) && <NumbersForm post={post} api={api} done={onSaved} />}
    </li>
  );
}

/** Each partner's own sync; a company keeps no LinkedIn sign-in of its own. */
function linkedInSyncLines(queue: MarketingQueue, view: PartnerView, syncs: Sync[], today: string) {
  const partners = queue.partners.filter(
    (partner) =>
      partner.slug !== null &&
      (view.kind === "all" || (view.kind === "mine" ? partner.is_self : partner.id === view.id)),
  );
  return partners.map((partner) => {
    const whose = view.kind === "mine" ? "" : `${partnerLabel(partner)}'s `;
    const sync = syncFor({ syncs, source: "linkedin_chrome", ownerId: partner.id });
    return sync ? syncLine(`${whose}LinkedIn sync`, sync, today) : `${whose}LinkedIn numbers: none yet`;
  });
}

export function LinkedInDay7({
  queue,
  view,
  syncs,
  notice: syncNotice,
  api,
  reload,
}: {
  queue: Read<MarketingQueue>;
  view: PartnerView;
  syncs: Read<Sync[]>;
  notice: ReactNode;
  api: Api;
  reload: () => void;
}) {
  const [notice, setNotice] = useState("");
  if (queue.state === "loading" || syncs.state === "loading")
    return (
      <p className="marketing-state" role="status">
        Reading LinkedIn numbers…
      </p>
    );
  if (queue.state === "failed" || syncs.state === "failed")
    return (
      <p className="marketing-state" role="status">
        LinkedIn numbers are unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );

  const allPartners = view.kind === "all";
  const posts = queue.data.linkedin_day_7;
  const missing = posts.filter(missingDay7);
  const onSaved = (message: string) => {
    setNotice(message);
    void api.reloadQueue();
  };
  return (
    <section className="marketing-linkedin" aria-label="LinkedIn day 7">
      {syncNotice}
      <div className="marketing-toolbar marketing-syncs">
        {linkedInSyncLines(queue.data, view, syncs.data, api.today).map((line) => (
          <p key={line} className="marketing-muted">
            {line}
          </p>
        ))}
        <p className="marketing-muted">
          {syncLine("Meta sync", syncFor({ syncs: syncs.data, source: "meta_insights", ownerId: null }), api.today)}
        </p>
        {notice && (
          <p className="marketing-feedback" role="status">
            {notice}
          </p>
        )}
      </div>
      <div className="marketing-scroll">
        {missing.length > 0 && (
          <ul className="marketing-linkedin-list" aria-label="Missing day-7 numbers">
            {missing.map((post) => (
              <PostRow key={post.post_id} post={post} api={api} allPartners={allPartners} onSaved={onSaved} />
            ))}
          </ul>
        )}
        {posts.length > missing.length && (
          <details>
            <summary>Measured posts ({posts.length - missing.length})</summary>
            <ul className="marketing-linkedin-list" aria-label="Measured posts">
              {posts
                .filter((post) => !missingDay7(post))
                .map((post) => (
                  <PostRow key={post.post_id} post={post} api={api} allPartners={allPartners} onSaved={onSaved} />
                ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
