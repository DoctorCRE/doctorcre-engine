import { publicInsightUrl, type RecordInsight, recordInsightRadarHref } from "../../../shared/record-insight.ts";
import { BUSINESS_TIME_ZONE } from "./js/business-date.ts";

const insightDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: BUSINESS_TIME_ZONE,
});
const formatInsightDate = (date: string) =>
  insightDay.format(new Date(date.length === 10 ? `${date}T12:00:00Z` : date));

const insightPlatforms = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", x: "X" };
const insightChecks = {
  inquiry: "Review the request",
  warm_reply: "Review the reply",
  public_research: "Verify location and timing",
  post_origin: "Review the source",
  local_context: "Verify location and timing",
};

const recordInsightStyles = {
  section: { minInlineSize: "0", overflowWrap: "anywhere" },
  summary: { minBlockSize: "44px", alignContent: "center", cursor: "pointer" },
  link: {
    display: "inline-grid",
    alignContent: "center",
    minBlockSize: "44px",
    minInlineSize: "44px",
    maxInlineSize: "100%",
    overflowWrap: "anywhere",
  },
} as const;

type Citation = { text: string; href?: string };
type InsightPost =
  | NonNullable<Extract<RecordInsight, { kind: "inquiry" }>["evidence"]["post"]>
  | Extract<RecordInsight, { kind: "post_origin" }>["evidence"];

function wholePostMetricsText(metrics: NonNullable<InsightPost["whole_post_metrics"]>): string {
  const { reactions, reactions_measured_on, comments, comments_measured_on, measured_on, window_days } = metrics;
  const reactionsDate = formatInsightDate(reactions_measured_on ?? measured_on);
  const commentsDate = formatInsightDate(comments_measured_on ?? measured_on);
  if (reactions !== undefined && comments !== undefined && reactionsDate !== commentsDate) {
    return `Whole post · ${reactions} reactions (measured ${reactionsDate}) · ${comments} comments (measured ${commentsDate}) · ${window_days}-day window`;
  }
  const measuredDate = reactions !== undefined ? reactionsDate : commentsDate;
  return [
    "Whole post",
    reactions === undefined ? "" : `${reactions} reactions`,
    comments === undefined ? "" : `${comments} comments`,
    `Measured ${measuredDate} · ${window_days}-day window`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function postCitation(post: InsightPost, sourceId: string, channel: string): Citation[] {
  const citation: Citation[] = [{ text: `${channel} · Published ${formatInsightDate(post.published_on)}` }];
  if (post.post_id !== sourceId) citation.push({ text: `Post ID · ${post.post_id}` });
  const postUrl = publicInsightUrl(post.source_url);
  if (postUrl) citation.push({ text: "Open post", href: postUrl });
  if (post.whole_post_metrics) {
    citation.push({ text: wholePostMetricsText(post.whole_post_metrics) });
  }
  return citation;
}

function publicSourceCitations(
  evidence: Extract<RecordInsight, { kind: "public_research" | "local_context" }>["evidence"],
): Citation[] {
  const sourceUrl = publicInsightUrl(evidence.source_url);
  const first: Citation = sourceUrl
    ? { text: evidence.source_label, href: sourceUrl }
    : { text: evidence.source_label };
  if ("registry_source_id" in evidence) {
    return [first, { text: `Registry source ID · ${evidence.registry_source_id}` }];
  }
  return [
    first,
    { text: `Radar item ID · ${evidence.radar_item_id}` },
    { text: "All Signals", href: recordInsightRadarHref(evidence) },
  ];
}

function recordInsightView(insight: RecordInsight) {
  const { kind, evidence, source_id } = insight;
  const post = kind === "inquiry" ? evidence.post : kind === "post_origin" ? evidence : undefined;
  const platform = post && insightPlatforms[post.platform];
  const distribution = post?.distribution === "paid" ? "Paid" : post?.distribution === "organic" ? "Organic" : "";
  const channel = [distribution, platform].filter(Boolean).join(" ");
  const date = formatInsightDate(insight.event_date);
  const dateLabel = insight.date_basis === "detected" ? `Detected ${date}` : date;
  const headline = [insight.headline, dateLabel, kind === "inquiry" ? channel : platform].filter(Boolean).join(" · ");
  const context = insight.opener_prompt ?? insightChecks[kind];
  const citation: Citation[] = [{ text: insight.link_reason }, { text: `Source ID · ${source_id}` }];

  if (kind === "inquiry") citation.push({ text: `Offer · ${evidence.offer.label}` });
  if (post) citation.push(...postCitation(post, source_id, channel));
  if (kind === "warm_reply") {
    const { sequence_name, last_sent_step } = evidence;
    citation.push({ text: last_sent_step === undefined ? sequence_name : `${sequence_name} · Step ${last_sent_step}` });
  }
  if (kind === "public_research" || kind === "local_context") citation.push(...publicSourceCitations(evidence));
  return { headline, context, citation };
}

export function RecordInsightBlock({ insight }: { insight: RecordInsight }) {
  const { headline, context, citation } = recordInsightView(insight);
  return (
    <section className="detail-panel" data-record-insight="" style={recordInsightStyles.section}>
      <p>{headline}</p>
      <p>{context}</p>
      <details>
        <summary style={recordInsightStyles.summary}>Evidence</summary>
        <ul>
          {citation.map(({ text, href }) => (
            <li key={text}>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" style={recordInsightStyles.link}>
                  {text}
                </a>
              ) : (
                text
              )}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
