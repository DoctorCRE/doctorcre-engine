import { Fragment } from "react";
import type { MarketingAttribution } from "../../../shared/marketing-attribution.ts";
import { dollars } from "./marketing-ads-model.ts";
import { attributionSourceLabel } from "./marketing-scorecard-model.ts";

const metrics = [
  ["unique_inquiries", "Unique inquiries"],
  ["actual_responses", "Actual responses"],
  ["qualified_conversations", "Qualified conversations"],
  ["engagements", "Engagements"],
  ["executed_representation", "Executed representation"],
  ["wins", "Wins"],
  ["collected_revenue_cents", "Collected revenue"],
  ["first_touches", "First inquiries"],
  ["subsequent_touches", "Follow-up inquiries"],
] as const;

function OutcomeFacts({ counts }: { counts: MarketingAttribution["totals"] }) {
  return (
    <dl className="v2-pane-facts" aria-label="Recorded outcomes">
      {metrics.map(([key, label]) => (
        <Fragment key={key}>
          <dt>{label}</dt>
          <dd>{key === "collected_revenue_cents" ? dollars(counts[key]) : counts[key].toLocaleString("en-US")}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

export function MarketingAttributionResults({ attribution }: { attribution: MarketingAttribution }) {
  if (!attribution.sources.length) return <p>No verified marketing results yet.</p>;
  return (
    <>
      <OutcomeFacts counts={attribution.totals} />
      <ul aria-label="By channel, campaign and source">
        {attribution.sources.map((source) => (
          <li key={JSON.stringify([source.origin, source.channel, source.ad_id])}>
            <details>
              <summary>{attributionSourceLabel(source)}</summary>
              <OutcomeFacts counts={source} />
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
