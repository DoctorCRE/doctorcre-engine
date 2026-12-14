import { Fragment } from "react";
import { words } from "./knowledge-values.tsx";
import type { ChannelRanking, MarketingBrain, MarketingQueue, Read, Week } from "./marketing.tsx";
import {
  adBadge,
  capMeter,
  type PaidScorecard,
  platformLabels,
  spendText,
  stageEstimateNote,
  stageReadingFacts,
} from "./marketing-ads-model.ts";
import { addDays, weekRange } from "./marketing-calendar-model.ts";
import { centralDay, percent } from "./marketing-display.tsx";
import { BadgeView } from "./marketing-review.tsx";
import { MarketingAttributionResults } from "./marketing-scorecard-attribution.tsx";
import { channelBlocks } from "./marketing-scorecard-model.ts";
import type { PartnerView } from "./marketing-view.ts";

const platformCounts = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([platform, posts]) => `${platformLabels[platform] ?? words(platform)} ${posts}`)
    .join(" · ");

const count = new Intl.NumberFormat("en-US");
const costPerLead = (cents: number | null, partial: boolean) =>
  cents === null ? "No leads yet" : spendText(cents, partial);
const plural = (n: number, one: string, many: string) => `${count.format(n)} ${n === 1 ? one : many}`;
const basisWords = { native: "high-intent actions per view", engagement: "engagement per view" } as const;

function rankedLine(post: ChannelRanking["posts"][number]) {
  return [
    centralDay(post.published_at),
    post.account_handle,
    percent(post.rate),
    post.rpi_vs_median === null ? undefined : `${post.rpi_vs_median.toFixed(1)}× median`,
    `at least ${percent(post.wilson_lb_90)} (90% sure)`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function ChannelRankings({
  rankings,
  view,
  accountIds,
}: {
  rankings: ChannelRanking[];
  view: PartnerView;
  accountIds: ReadonlySet<string>;
}) {
  const filtered = view.kind !== "all";
  const blocks = channelBlocks(rankings, filtered ? accountIds : null);
  return (
    <section className="marketing-scroll marketing-score-channels" aria-label="Channel rankings">
      <h2>Channel rankings</h2>
      {blocks.length === 0 ? (
        <p className="marketing-muted">No posts 7–30 days old yet.</p>
      ) : (
        filtered && <p className="marketing-muted">Whole-team median and counts.</p>
      )}
      <div className="marketing-score-grid">
        {blocks.map((block) => {
          const title = `${platformLabels[block.platform] ?? words(block.platform)} · 30 days`;
          return (
            <article key={block.platform} aria-label={title}>
              <h3>{title}</h3>
              <div className="marketing-checks">
                <span className="marketing-badges">
                  <BadgeView
                    badge={{
                      tone: "quiet",
                      label: `${plural(block.mature_posts, "post", "posts")} · ${plural(block.impressions, "view", "views")}`,
                    }}
                  />
                  {!block.sample_sufficient && <BadgeView badge={{ tone: "hold", label: "Too few posts to rank" }} />}
                </span>
                <dl className="v2-pane-facts marketing-facts">
                  <dt>Median</dt>
                  <dd>
                    {percent(block.median_rate)} {basisWords[block.basis]}
                  </dd>
                </dl>
                {block.noneMine ? (
                  <p className="marketing-muted">
                    {view.kind === "mine" ? "None of your posts" : "None of this partner's posts"} in this channel are
                    old enough to rank.
                  </p>
                ) : (
                  <ul className="marketing-rows">
                    {block.posts.map((post) => (
                      <li key={post.post_id}>
                        <span className="marketing-row-title">{post.text_preview || "No caption"}</span>
                        <span>{rankedLine(post)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ColdAudiences({ cold }: { cold: Week["cold"] }) {
  const groups = [
    { label: "Practice types", names: cold.practice_types.map(words) },
    { label: "Practice stages", names: cold.practice_stages.map(words) },
    { label: "Markets", names: cold.markets.map((market) => market.name) },
  ].filter(({ names }) => names.length > 0);
  const total = groups.reduce((sum, { names }) => sum + names.length, 0);
  return (
    <section className="marketing-scroll marketing-score-cold" aria-label="Cold audiences">
      <h2>Cold audiences</h2>
      {total === 0 ? (
        <p className="marketing-muted">Every audience had a post in the last four weeks.</p>
      ) : (
        <>
          <p className="marketing-muted">
            {plural(total, "audience", "audiences")} had no post in the last four weeks.
          </p>
          {groups.map(({ label, names }) => (
            <details key={label}>
              <summary>
                {label} ({names.length})
              </summary>
              <p>{names.join(", ")}</p>
            </details>
          ))}
        </>
      )}
    </section>
  );
}

function HeardAbout({ read }: { read: Read<PaidScorecard> }) {
  if (read.state !== "ready" || !read.data.heard_about) return null;
  const { answers, other, unanswered } = read.data.heard_about;
  const total = answers.reduce((sum, { inquiries }) => sum + inquiries, other + unanswered);
  return (
    <section className="marketing-scroll marketing-score-heard" aria-label="How they heard about us">
      <h2>How they heard about us</h2>
      {total === 0 ? (
        <p className="marketing-muted">No inquiries this month</p>
      ) : (
        <>
          <ul className="marketing-rows">
            {answers.map(({ answer, inquiries }) => (
              <li key={answer}>
                <span className="marketing-row-title">
                  {answer} · {plural(inquiries, "inquiry", "inquiries")}
                </span>
                <span className="marketing-share" aria-hidden="true">
                  <span style={{ inlineSize: `${(inquiries / total) * 100}%` }} />
                </span>
              </li>
            ))}
          </ul>
          <p className="marketing-muted">
            Other answers {count.format(other)} · No answer {count.format(unanswered)}
          </p>
        </>
      )}
    </section>
  );
}

function StageReadings({
  results,
  partial = false,
}: {
  results: Parameters<typeof stageReadingFacts>[0];
  partial?: boolean;
}) {
  return stageReadingFacts(results, partial).map(({ label, value }) => (
    <Fragment key={label}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </Fragment>
  ));
}

/** Spend missing readings makes every cost a lower bound. */
function PaidNumbers({ results }: { results: PaidScorecard["paid"] }) {
  const partial = !results.spend_complete;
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
      <dd>{costPerLead(results.cost_per_lead_cents, partial)}</dd>
      <StageReadings results={results} partial={partial} />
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

function inquirySubmissions(inquiries: Week["demand"]["inquiries"]) {
  if (!inquiries) return "Submission counts unavailable";
  if (inquiries.length === 0) return "No submissions";
  const totals = { new_lead: 0, known_contact: 0, needs_review: 0 };
  for (const { outcome } of inquiries) totals[outcome] += 1;
  return [
    plural(inquiries.length, "submission", "submissions"),
    `${count.format(totals.new_lead)} new`,
    `${count.format(totals.known_contact)} known`,
    `${count.format(totals.needs_review)} needs review`,
  ].join(" · ");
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
  const { paid, organic, ads, ceiling_cents, hub_views } = read.data;
  const hasInquiries = [paid.inquiries, organic.inquiries].some(
    (totals) => totals && Object.values(totals).some(Boolean),
  );
  if (
    !ads.length &&
    ceiling_cents === null &&
    !hasInquiries &&
    !hub_views &&
    !organic.page_views &&
    !organic.qualified_conversations
  )
    return null;
  const partial = !paid.spend_complete;
  const spend =
    ceiling_cents === null
      ? `${spendText(paid.spend_cents, partial)} · No ceiling set`
      : capMeter({ spent_cents: paid.spend_cents, cap_cents: ceiling_cents, partial }).label;
  return (
    <section className="marketing-scroll marketing-score-paid" aria-label="Paid ads this month">
      <h2>Paid ads this month</h2>
      <div
        className="marketing-ad-fields"
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))" }}
      >
        <div>
          <h3>Paid</h3>
          <dl className="v2-pane-facts marketing-facts" aria-label="Paid results">
            <dt>Spend</dt>
            <dd>{spend}</dd>
            <PaidNumbers results={paid} />
          </dl>
          {paid.inquiries && <InquiryTotals results={paid.inquiries} />}
        </div>
        <div>
          <h3>Organic</h3>
          <dl className="v2-pane-facts marketing-facts" aria-label="Organic results">
            {hub_views !== undefined && (
              <>
                <dt>Hub views</dt>
                <dd>{count.format(hub_views)}</dd>
              </>
            )}
            <dt>Human clicks</dt>
            <dd>{count.format(organic.human_clicks)}</dd>
            <dt>Leads</dt>
            <dd>{count.format(organic.leads)}</dd>
            <StageReadings results={organic} />
          </dl>
          {organic.inquiries && <InquiryTotals results={organic.inquiries} />}
        </div>
      </div>
      <p className="marketing-muted">{stageEstimateNote}</p>
      {ads.length > 0 && (
        <ul className="marketing-rows" aria-label="Ad results">
          {ads.map((ad) => (
            <li key={ad.ad_id}>
              <span className="marketing-row-title">
                {ad.name} · {adBadge({ status: ad.status, pending_control: null }).label}
              </span>
              <dl className="v2-pane-facts marketing-facts">
                <dt>Spend</dt>
                <dd>{spendText(ad.spend_cents, !ad.spend_complete)}</dd>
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
  selectedWeek,
  brain,
  queue,
  view,
  paid,
  reloadPaid,
  reload,
}: {
  brief: Read<Week>;
  selectedWeek: string;
  brain: Read<MarketingBrain>;
  queue: Read<MarketingQueue>;
  view: PartnerView;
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
  const allPartners = view.kind === "all";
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
  const previous = weekRange(addDays(selectedWeek, -7));
  const stats = [
    [`Team inquiries · ${weekRange(selectedWeek)}`, inquirySubmissions(week.demand.inquiries)],
    [`Day-7 coverage · ${previous}`, `${covered.length} of ${published.length} published posts`],
    [`Best format · ${previous}`, bestFormat ? words(bestFormat) : "Not enough day-7 numbers"],
    ["Attributed leads · all time", count.format(week.demand.attributions.length)],
    ["Link clicks · past 30 days", count.format(clicks)],
    [
      "AI writing check · 30 days to week end",
      `${detector.passed} of ${scored} scored passed · ${detector.flagged} flagged · ${detector.not_scored_short} too short`,
    ],
  ] as const;

  return (
    <div className="marketing-scorecard">
      <section className="marketing-scroll marketing-score-week" aria-label="Results">
        <h2>Results</h2>
        <dl className="marketing-stats">
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ChannelRankings rankings={brain.data.channel_rankings} view={view} accountIds={accountIds} />
      {paid.state === "ready" && paid.data.attribution && (
        <section className="marketing-scroll" aria-label="Verified marketing results">
          <h2>Verified marketing results</h2>
          <p className="marketing-muted">This month · Both partners</p>
          <MarketingAttributionResults attribution={paid.data.attribution} />
        </section>
      )}
      <HeardAbout read={paid} />
      <section className="marketing-scroll marketing-score-averages" aria-label="Averages">
        <h2>Top ideas and templates</h2>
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
      <ColdAudiences cold={week.cold} />
    </div>
  );
}
