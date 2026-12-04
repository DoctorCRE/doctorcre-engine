import { useState } from "react";
import { words } from "./knowledge-values.tsx";
import { type Api, centralDay, type MarketingQueue, platformLabels, type Read, type Week } from "./marketing.tsx";

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const platformCounts = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([platform, posts]) => `${platformLabels[platform] ?? words(platform)} ${posts}`)
    .join(" · ");

type Lesson = Week["lessons"]["revisions"][number];

function Lessons({ lessons, api, canDecide }: { lessons: Lesson[]; api: Api; canDecide: boolean }) {
  const [decided, setDecided] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const decide = async (lesson: Lesson, decision: "approve" | "decline") => {
    const key = `${lesson.item_id}:${lesson.version}`;
    setBusy(key);
    // An approved lesson feeds drafting from its effective day, so approval starts it today.
    const dates = decision === "approve" ? { effective_on: api.today, last_checked_on: api.today } : {};
    const result = await api.save(
      `/api/engine/knowledge/${encodeURIComponent(lesson.item_id)}/${lesson.version}/decision`,
      { decision, ...dates },
    );
    setBusy("");
    setDecided({
      ...decided,
      [key]: result.ok
        ? decision === "approve"
          ? "Approved."
          : "Declined."
        : result.error === "version_conflict"
          ? "Someone already decided this lesson."
          : "Not saved. Try again.",
    });
    if (result.ok || result.error === "version_conflict") api.reloadWeek();
  };
  if (!lessons.length) return <p className="marketing-muted">No proposed lessons.</p>;
  return (
    <ul className="marketing-lessons">
      {lessons.map((lesson) => {
        const key = `${lesson.item_id}:${lesson.version}`;
        return (
          <li key={key} aria-label={lesson.title}>
            <p className="marketing-row-title">
              {lesson.title}
              <span className="marketing-muted"> · {lesson.private_to_user_id ? "Your voice" : "Shared"}</span>
            </p>
            {lesson.notes && <p className="marketing-row-text">{lesson.notes}</p>}
            {decided[key] ? (
              <p className="marketing-feedback" role="status">
                {decided[key]}
              </p>
            ) : (
              canDecide && (
                <div className="marketing-actions">
                  <button
                    className="btn"
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(lesson, "approve")}
                  >
                    Approve
                  </button>
                  <button
                    className="btn btn-quiet"
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(lesson, "decline")}
                  >
                    Decline
                  </button>
                </div>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Scorecard({
  brief,
  queue,
  allPartners,
  canDecide,
  api,
  reload,
}: {
  brief: Read<Week>;
  queue: Read<MarketingQueue>;
  allPartners: boolean;
  canDecide: boolean;
  api: Api;
  reload: () => void;
}) {
  if (brief.state === "loading" || queue.state === "loading") return <p role="status">Reading the scorecard…</p>;
  if (brief.state === "failed" || queue.state === "failed")
    return (
      <p role="status">
        The scorecard is unavailable.{" "}
        <button className="btn" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );

  const week = brief.data;
  const { accounts, detector_summary: detector, posts: queued } = queue.data;
  const accountIds = new Set(accounts.map(({ id }) => id));
  const published = week.posts.filter((post) => post.status === "published" && accountIds.has(post.social_account_id));
  const covered = published.filter(
    (post) => post.day_7 && Object.values(post.day_7).every((reading) => reading.value !== null),
  );
  const results = new Map(week.day_7.accounts.map((account) => [account.id, account]));
  const publishedById = new Map(published.map((post) => [post.id, post]));
  const best = week.day_7.accounts
    .filter(({ best }) => publishedById.has(best.id))
    .sort((a, b) => b.best.engagement_per_view - a.best.engagement_per_view)[0];
  const bestFormat = best && publishedById.get(best.best.id)?.format;
  const templateName = (id: string) =>
    queued.find((post) => post.template?.id === id)?.template?.name ?? "Earlier template";
  const ideaName = (id: string) => queued.find((post) => post.idea?.id === id)?.idea?.angle ?? "Earlier idea";
  const clicks = week.demand.links.reduce((sum, link) => sum + link.human_clicks, 0);
  const scored = detector.total_checked - detector.not_scored_short;
  const cold = [
    ...week.cold.practice_types.map(words),
    ...week.cold.practice_stages.map(words),
    ...week.cold.markets.map((market) => market.name),
  ];
  const proposed = week.lessons.revisions.filter((lesson) => lesson.status === "proposed");

  return (
    <div className="marketing-scorecard">
      <section aria-label="Last week">
        <h2>Last week</h2>
        <dl className="marketing-facts">
          <dt>Day-7 coverage</dt>
          <dd>
            {covered.length} of {published.length} published posts
          </dd>
          <dt>Best format</dt>
          <dd>{bestFormat ? words(bestFormat) : "Not enough day-7 numbers"}</dd>
        </dl>
      </section>
      <section aria-label="Top and bottom posts">
        <h2>Top and bottom posts</h2>
        {accounts.length === 0 ? (
          <p className="marketing-muted">No posts with complete day-7 numbers.</p>
        ) : (
          <ul className="marketing-rows">
            {accounts.map((account) => {
              const result = results.get(account.id);
              return (
                <li key={account.id}>
                  <span className="marketing-row-title">
                    {platformLabels[account.platform] ?? words(account.platform)} · {account.handle}
                    {allPartners && <span className="marketing-owner">{account.owner.name}</span>}
                  </span>
                  {result ? (
                    <span>
                      Top {percent(result.best.engagement_per_view)} on {centralDay(result.best.published_at)} · Bottom{" "}
                      {percent(result.worst.engagement_per_view)} on {centralDay(result.worst.published_at)}
                    </span>
                  ) : (
                    <span className="marketing-muted">No posts with complete day-7 numbers.</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-label="Team totals">
        <h2>Team totals</h2>
        <dl className="marketing-facts">
          <dt>Attributed leads</dt>
          <dd>{week.demand.attributions.length}</dd>
          <dt>Link clicks</dt>
          <dd>{clicks} in 30 days</dd>
          <dt>AI writing check</dt>
          <dd>
            {detector.passed} of {scored} scored passed · {detector.flagged} flagged · {detector.not_scored_short} too
            short
          </dd>
        </dl>
      </section>
      <section aria-label="Averages">
        <h2>Team averages for ideas and templates</h2>
        <ul className="marketing-rows">
          {week.day_7.ideas.map((idea) => (
            <li key={idea.idea_id}>
              <span className="marketing-row-title">{ideaName(idea.idea_id)}</span>
              <span>
                {percent(idea.engagement_per_view)} · {platformCounts(idea.platform_post_counts)}
              </span>
            </li>
          ))}
          {week.day_7.templates.map((template) => (
            <li key={template.design_template_id}>
              <span className="marketing-row-title">{templateName(template.design_template_id)}</span>
              <span>
                {percent(template.engagement_per_view)} · {platformCounts(template.platform_post_counts)}
              </span>
            </li>
          ))}
        </ul>
        {week.day_7.ideas.length + week.day_7.templates.length === 0 && (
          <p className="marketing-muted">No averages yet.</p>
        )}
      </section>
      <section aria-label="Cold audiences">
        <h2>Cold audiences</h2>
        <p>{cold.length ? cold.join(", ") : "Every audience had a post in the last four weeks."}</p>
      </section>
      <section aria-label="Proposed lessons">
        <h2>Proposed lessons</h2>
        <Lessons lessons={proposed} api={api} canDecide={canDecide} />
      </section>
    </div>
  );
}
