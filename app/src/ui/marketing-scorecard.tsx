import { words } from "./knowledge-values.tsx";
import {
  centralDay,
  type MarketingBrain,
  type MarketingQueue,
  percent,
  platformLabels,
  type Read,
  type Week,
} from "./marketing.tsx";
import { adBadge, capMeter, dollars, type PaidScorecard } from "./marketing-ads-model.ts";

const platformCounts = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([platform, posts]) => `${platformLabels[platform] ?? words(platform)} ${posts}`)
    .join(" · ");

const count = new Intl.NumberFormat("en-US");
const costPerLead = (cents: number | null) => (cents === null ? "No leads yet" : dollars(cents));

function PaidNumbers({ results }: { results: PaidScorecard["paid"] }) {
  return (
    <>
      <dt>Impressions</dt>
      <dd>{count.format(results.impressions)}</dd>
      <dt>Link clicks</dt>
      <dd>{count.format(results.link_clicks)}</dd>
      <dt>Human clicks</dt>
      <dd>{count.format(results.human_clicks)}</dd>
      <dt>Leads</dt>
      <dd>{count.format(results.leads)}</dd>
      <dt>Cost per lead</dt>
      <dd>{costPerLead(results.cost_per_lead_cents)}</dd>
    </>
  );
}

function InquiryTotals({ results }: { results: NonNullable<PaidScorecard["paid"]["inquiries"]> }) {
  return (
    <p>
      Inquiries: {count.format(results.new_lead)} new leads, {count.format(results.known_contact)} already known,{" "}
      {count.format(results.needs_review)} to review
    </p>
  );
}

function PaidSection({ read, reload }: { read: Read<PaidScorecard>; reload: () => Promise<unknown> }) {
  if (read.state === "loading") return null;
  if (read.state === "failed")
    return (
      <section className="marketing-scroll marketing-score-paid" aria-label="Paid ads this month">
        <h2>Paid ads this month</h2>
        <p role="status">
          Paid ad results are unavailable.{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      </section>
    );
  const { paid, organic, ads, ceiling_cents } = read.data;
  const hasInquiries = [paid.inquiries, organic.inquiries].some(
    (totals) => totals && Object.values(totals).some(Boolean),
  );
  if (!ads.length && ceiling_cents === null && !hasInquiries) return null;
  const spend =
    ceiling_cents === null
      ? `${dollars(paid.spend_cents)} · No ceiling set`
      : capMeter({ spent_cents: paid.spend_cents, cap_cents: ceiling_cents }).label;
  return (
    <section className="marketing-scroll marketing-score-paid" aria-label="Paid ads this month">
      <h2>Paid ads this month</h2>
      <div className="marketing-ad-fields">
        <div>
          <h3>Paid</h3>
          <dl className="marketing-facts">
            <dt>Spend</dt>
            <dd>{spend}</dd>
            <PaidNumbers results={paid} />
          </dl>
          {paid.inquiries && <InquiryTotals results={paid.inquiries} />}
        </div>
        <div>
          <h3>Organic</h3>
          <dl className="marketing-facts">
            <dt>Human clicks</dt>
            <dd>{count.format(organic.human_clicks)}</dd>
            <dt>Leads</dt>
            <dd>{count.format(organic.leads)}</dd>
          </dl>
          {organic.inquiries && <InquiryTotals results={organic.inquiries} />}
        </div>
      </div>
      {ads.length > 0 && (
        <ul className="marketing-rows" aria-label="Ad results">
          {ads.map((ad) => (
            <li key={ad.ad_id}>
              <span className="marketing-row-title">
                {ad.name} · {adBadge({ status: ad.status, pending_control: null }).label}
              </span>
              <dl className="marketing-facts">
                <dt>Spend</dt>
                <dd>{dollars(ad.spend_cents)}</dd>
                <PaidNumbers results={ad} />
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Scorecard({
  brief,
  brain,
  queue,
  allPartners,
  paid,
  reloadPaid,
  reload,
}: {
  brief: Read<Week>;
  brain: Read<MarketingBrain>;
  queue: Read<MarketingQueue>;
  allPartners: boolean;
  paid: Read<PaidScorecard>;
  reloadPaid: () => Promise<unknown>;
  reload: () => void;
}) {
  if (brief.state === "loading" || brain.state === "loading" || queue.state === "loading")
    return (
      <p className="marketing-state" role="status">
        Reading the scorecard…
      </p>
    );
  if (brief.state === "failed" || brain.state === "failed" || queue.state === "failed")
    return (
      <p className="marketing-state" role="status">
        The scorecard is unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );

  const week = brief.data;
  const { accounts, detector_summary: detector } = queue.data;
  const { ideas, templates } = brain.data.averages;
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
  const clicks = week.demand.links.reduce((sum, link) => sum + link.human_clicks, 0);
  const scored = detector.total_checked - detector.not_scored_short;
  const cold = [
    ...week.cold.practice_types.map(words),
    ...week.cold.practice_stages.map(words),
    ...week.cold.markets.map((market) => market.name),
  ];

  return (
    <div className="marketing-scorecard">
      <section className="marketing-scroll marketing-score-week" aria-label="Last week">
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
      <PaidSection read={paid} reload={reloadPaid} />
      <section className="marketing-scroll marketing-score-posts" aria-label="Top and bottom posts">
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
      <section className="marketing-scroll marketing-score-totals" aria-label="Team totals">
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
      <section className="marketing-scroll marketing-score-averages" aria-label="Averages">
        <h2>Team averages for ideas and templates</h2>
        <ul className="marketing-rows">
          {ideas.map((idea) => (
            <li key={idea.idea_id}>
              <span className="marketing-row-title">{idea.angle}</span>
              <span>
                Idea · {percent(idea.engagement_per_view)} · {platformCounts(idea.platform_post_counts)}
              </span>
            </li>
          ))}
          {templates.map((template) => (
            <li key={template.design_template_id}>
              <span className="marketing-row-title">{template.name}</span>
              <span>
                Template · {percent(template.engagement_per_view)} · {platformCounts(template.platform_post_counts)}
              </span>
            </li>
          ))}
        </ul>
        {ideas.length + templates.length === 0 && <p className="marketing-muted">No averages yet.</p>}
      </section>
      <section className="marketing-scroll marketing-score-cold" aria-label="Cold audiences">
        <h2>Cold audiences</h2>
        <p>{cold.length ? cold.join(", ") : "Every audience had a post in the last four weeks."}</p>
      </section>
    </div>
  );
}
