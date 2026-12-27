import type { LeadCampaignScorecard, LeadCampaignScorecardCounts } from "../../../../shared/lead-management-wire.ts";
import { MarketingAttributionResults } from "../marketing-scorecard-attribution.tsx";
import { playLabels, verticalLabels } from "./client.ts";
import { OutcomesView } from "./outcomes-view.tsx";

type Metric = { key: keyof LeadCampaignScorecardCounts; label: string };
const metrics: Metric[] = [
  { key: "sent", label: "Sent" },
  { key: "replied", label: "Replied" },
  { key: "bounced", label: "Bounced" },
  { key: "promoted", label: "Promoted" },
  { key: "deals_opened", label: "Deals opened" },
];
const breakdownMetrics: Metric[] = [{ key: "enrolled", label: "Enrolled" }, ...metrics];

function ResultsTable({
  title,
  rowLabel,
  rows,
  breakdown = false,
}: {
  title: string;
  rowLabel: string;
  rows: { name: string; counts: LeadCampaignScorecardCounts }[];
  breakdown?: boolean;
}) {
  const columns = breakdown ? breakdownMetrics : metrics;
  if (!rows.length)
    return (
      <section className="lead-management-card">
        <h4>{title}</h4>
        <p>No results yet.</p>
      </section>
    );
  return (
    <div className="lead-management-card lead-management-results">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{rowLabel}</th>
            {columns.map(({ key, label }) => (
              <th key={key} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, counts }) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {columns.map(({ key, label }) => (
                <td key={key}>
                  <span aria-hidden="true">{label}</span>
                  {counts[key].toLocaleString("en-US")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const zeroCounts: LeadCampaignScorecardCounts = {
  enrolled: 0,
  sent: 0,
  replied: 0,
  positive: 0,
  bounced: 0,
  promoted: 0,
  deals_opened: 0,
};

export function ScorecardView({ scorecard }: { scorecard: LeadCampaignScorecard }) {
  return (
    <section className="lead-management-stack" aria-label="Scorecard results">
      <OutcomesView />
      <p className="lead-management-muted">All time · Both partners. Outreach replies include opt-outs.</p>
      {scorecard.attribution && (
        <section className="lead-management-card" aria-label="Verified marketing results">
          <h4>Verified marketing results</h4>
          <MarketingAttributionResults attribution={scorecard.attribution} />
        </section>
      )}
      {scorecard.sequences.length === 0 && <p>No sequence results yet.</p>}
      {scorecard.sequences.map((sequence) => (
        <ResultsTable
          key={sequence.sequence_id}
          title={sequence.name}
          rowLabel="Touch"
          rows={[1, 2, 3].map((step) => ({
            name: `Touch ${step}`,
            counts: sequence.touches.find(({ step_order }) => step_order === step) ?? zeroCounts,
          }))}
        />
      ))}
      <ResultsTable
        title="By campaign type"
        rowLabel="Play"
        rows={scorecard.by_play.map((row) => ({ name: playLabels[row.play_category], counts: row }))}
        breakdown
      />
      <ResultsTable
        title="By practice type"
        rowLabel="Vertical"
        rows={scorecard.by_vertical.map((row) => ({ name: verticalLabels[row.vertical], counts: row }))}
        breakdown
      />
      <ResultsTable
        title="By County"
        rowLabel="County"
        rows={scorecard.by_county.map((row) => ({ name: row.county, counts: row }))}
        breakdown
      />
    </section>
  );
}
