import { type ReactNode, useMemo, useState } from "react";
import {
  type ConfirmedFactSelection,
  type PartnerSlug,
  partnerLabel,
  type WeeklyCallRosterDeal,
  type WeeklyCoverageRow,
  type WeeklyUpdateCopy,
} from "./client.ts";
import { copyTone, coverageTone, sourceTone } from "./tone.ts";

type WeeklyEmailSlotContext = {
  readonly callId: string;
  readonly dealId: string;
  readonly copy: WeeklyUpdateCopy;
  readonly viewer: PartnerSlug;
  readonly onUpdated: () => void;
};

export type WeeklyEmailSlot = {
  readonly renderCopy: (context: WeeklyEmailSlotContext) => ReactNode;
};

export type WeeklyCoverageProps = {
  readonly callId: string;
  readonly viewer: PartnerSlug;
  readonly roster: readonly WeeklyCallRosterDeal[];
  readonly coverage: readonly WeeklyCoverageRow[];
  readonly canPrepare: { readonly allowed: boolean; readonly reason: string | null };
  readonly preparing: boolean;
  readonly onPrepare: (confirmedFacts: readonly ConfirmedFactSelection[]) => Promise<void>;
  readonly emailSlot?: WeeklyEmailSlot | undefined;
  readonly onRefresh: () => void;
};

const copyStateLabels: Record<WeeklyUpdateCopy["state"], string> = {
  gathering: "Gathering",
  held: "Held",
  writing: "Writing",
  review: "Ready to review",
  editing: "Editing",
  skipped: "Skipped",
  check_facts: "Check facts",
  queued: "Queued",
  stopped: "Stopped",
  pending: "Pending",
  sent: "Sent",
  failed: "Failed",
};

const roleLabels: Record<string, string> = {
  client: "Client",
  client_contact: "Client contact",
  attorney: "Attorney",
  lender: "Lender",
  title: "Title",
  cpa: "CPA",
  contractor: "General contractor",
  architect: "Architect",
  equipment_it: "Equipment and IT",
};

const sourceStatusLabels: Record<string, string> = {
  current: "Current",
  changed: "Changed",
  contradicted: "Contradicted",
  withdrawn: "Withdrawn",
  inaccessible: "Unavailable",
};

function audienceLabel(copy: WeeklyUpdateCopy): string {
  if (copy.audience === "client") return "Client";
  return `Vendor · ${roleLabels[copy.role] ?? copy.role}`;
}

function coverageStatusLabel(row: WeeklyCoverageRow): string {
  if (row.status === "assign_owner") return "Assign owner";
  if (row.status === "ready") return "Ready";
  if (row.status === "held") return "Held";
  if (row.status === "quiet") return "No verified change";
  return "Pending";
}

// Enforce strict owner isolation: only the deal owner sees private facts, recipients, and saved copies.
function ownPreparation(row: WeeklyCoverageRow | undefined, viewer: PartnerSlug) {
  return row?.owner === viewer && row.owner_preparation?.owner === viewer ? row.owner_preparation : null;
}

function summarizeCoverage(
  activeDeals: readonly WeeklyCallRosterDeal[],
  coverageByDeal: ReadonlyMap<string, WeeklyCoverageRow>,
  viewer: PartnerSlug,
) {
  const rows = activeDeals.map((deal) => coverageByDeal.get(deal.id));
  const copies = rows
    .flatMap((row) => ownPreparation(row, viewer)?.copies ?? [])
    .filter((copy) => copy.owner === viewer);
  const count = <T,>(items: readonly T[], match: (item: T) => boolean) => items.filter(match).length;
  return {
    total: activeDeals.length,
    ownDeals: count(activeDeals, (deal) => deal.owner === viewer),
    preparedDeals: count(rows, (row) => row !== undefined && row.status !== "pending"),
    readyCopies: count(copies, ({ state }) => state === "review" || state === "editing"),
    sentCopies: count(copies, ({ state }) => state === "sent"),
    quietDeals: count(rows, (row) => row?.status === "quiet"),
    heldDeals: count(rows, (row) => row?.status === "held" || row?.status === "assign_owner"),
  };
}

export function WeeklyCoverage({
  callId,
  viewer,
  roster,
  coverage,
  canPrepare,
  preparing,
  onPrepare,
  emailSlot,
  onRefresh,
}: WeeklyCoverageProps) {
  const [factChoices, setFactChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [openCopyId, setOpenCopyId] = useState<string | null>(null);
  const coverageByDeal = useMemo(() => new Map(coverage.map((row) => [row.deal_id, row])), [coverage]);
  const activeDeals = useMemo(() => roster.filter((deal) => deal.active), [roster]);

  const summary = useMemo(
    () => summarizeCoverage(activeDeals, coverageByDeal, viewer),
    [activeDeals, coverageByDeal, viewer],
  );

  function isFactConfirmed(dealId: string, factId: string, defaultValue: boolean): boolean {
    const key = `${dealId}:${factId}`;
    return factChoices.has(key) ? Boolean(factChoices.get(key)) : defaultValue;
  }

  function toggleFact(dealId: string, factId: string, nextValue: boolean) {
    setFactChoices((previous) => {
      const copy = new Map(previous);
      copy.set(`${dealId}:${factId}`, nextValue);
      return copy;
    });
  }

  function collectConfirmedFacts(): ConfirmedFactSelection[] {
    const confirmed: ConfirmedFactSelection[] = [];
    for (const deal of activeDeals) {
      for (const fact of ownPreparation(coverageByDeal.get(deal.id), viewer)?.candidate_facts ?? []) {
        if (isFactConfirmed(deal.id, fact.id, fact.confirmed)) {
          confirmed.push({ deal_id: deal.id, fact_id: fact.id });
        }
      }
    }
    return confirmed;
  }

  return (
    <section className="wc-section" aria-label="Prepare updates">
      <div className="wc-section-head">
        <div>
          <h2 className="wc-section-title">Prepare updates</h2>
          <p className="wc-meta">
            {summary.total} active deals · {summary.ownDeals} owned by {partnerLabel(viewer)} · {summary.readyCopies}{" "}
            ready to review · {summary.sentCopies} sent
          </p>
        </div>
        <div className="wc-prepare-actions">
          <button
            type="button"
            className="v2-btn v2-btn--primary"
            disabled={!canPrepare.allowed || preparing}
            onClick={() => void onPrepare(collectConfirmedFacts())}
          >
            {preparing ? "Preparing updates…" : "Prepare updates"}
          </button>
        </div>
      </div>

      {!canPrepare.allowed && canPrepare.reason && (
        <p className="wc-inline-warn" role="status">
          {canPrepare.reason}
        </p>
      )}

      <div className="wc-progress-band">
        <div className="wc-progress-meta">
          <span>
            Coverage progress: {summary.preparedDeals} of {summary.total} active deals checked
          </span>
          <span>
            {summary.quietDeals} quiet · {summary.heldDeals} held
          </span>
        </div>
        <progress className="wc-progress" max={Math.max(1, summary.total)} value={summary.preparedDeals} />
      </div>

      {activeDeals.length === 0 ? (
        <p className="wc-empty">No active deals in this call roster.</p>
      ) : (
        <ol className="wc-coverage-list">
          {activeDeals.map((deal) => {
            const row = coverageByDeal.get(deal.id);
            const isViewerOwner = deal.owner === viewer && row?.owner === viewer;
            const privatePrep = deal.owner === viewer ? ownPreparation(row, viewer) : null;

            return (
              <li
                key={deal.id}
                className="wc-coverage-card"
                data-coverage-deal={deal.id}
                data-owner={deal.owner ?? "unassigned"}
              >
                <div className="wc-coverage-head">
                  <div className="wc-coverage-title-group">
                    <h3 className="wc-deal-name">{deal.name}</h3>
                    <span className="wc-pill wc-pill--neutral">{partnerLabel(deal.owner)}</span>
                    {row && (
                      <span className="wc-pill" data-tone={coverageTone[row.status]}>
                        {coverageStatusLabel(row)}
                      </span>
                    )}
                    {row && !row.discussed && <span className="wc-pill wc-pill--quiet">Undiscussed</span>}
                  </div>
                  <span className="wc-meta">
                    {row ? `${row.shared_evidence_count} shared sources` : "Not checked yet"}
                  </span>
                </div>

                {row?.gap && row.gap !== coverageStatusLabel(row) && <p className="wc-meta">{row.gap}</p>}

                {row && row.shared_sources.length > 0 && (
                  <ul className="wc-source-list" aria-label={`Shared sources for ${deal.name}`}>
                    {row.shared_sources.map((source) => (
                      <li key={`${source.kind}:${source.label}:${source.at}`} className="wc-source-item">
                        <span>{source.label}</span>
                        <span className="wc-source-status" data-tone={sourceTone[source.status]}>
                          {sourceStatusLabels[source.status] ?? source.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {!isViewerOwner && (
                  <p className="wc-meta">
                    {deal.owner
                      ? `Owned by ${partnerLabel(deal.owner)} · Coverage only`
                      : "Assign owner before preparing drafts."}
                  </p>
                )}

                {privatePrep && (privatePrep.candidate_facts.length > 0 || privatePrep.copies.length > 0) && (
                  <div className="wc-private-band" data-owner-private={viewer}>
                    {privatePrep.candidate_facts.length > 0 && (
                      <fieldset className="wc-fact-group">
                        <legend className="wc-field-label">Verified facts for {partnerLabel(viewer)}</legend>
                        {privatePrep.candidate_facts.map((fact) => {
                          const checked = isFactConfirmed(deal.id, fact.id, fact.confirmed);
                          return (
                            <label key={fact.id} className="wc-fact-option">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={preparing}
                                onChange={(event) => toggleFact(deal.id, fact.id, event.currentTarget.checked)}
                              />
                              <span>{fact.summary}</span>
                              <span className="wc-pill wc-pill--neutral">
                                {fact.audience === "client" ? "Client" : "Vendor"}
                              </span>
                            </label>
                          );
                        })}
                      </fieldset>
                    )}

                    {privatePrep.copies.length > 0 && (
                      <ul className="wc-copy-list" aria-label={`Update drafts for ${deal.name}`}>
                        {privatePrep.copies
                          .filter((copy) => copy.owner === viewer)
                          .map((copy) => {
                            const expanded = openCopyId === copy.update_id;
                            return (
                              <li key={copy.update_id} className="wc-copy-item" data-update-id={copy.update_id}>
                                <div className="wc-copy-head">
                                  <div className="wc-copy-meta">
                                    <strong>{audienceLabel(copy)}</strong>
                                    <span>
                                      {copy.recipient_name} · {copy.address}
                                    </span>
                                  </div>
                                  <div className="wc-action-row">
                                    <span className="wc-pill" data-tone={copyTone[copy.state]}>
                                      {copyStateLabels[copy.state]}
                                    </span>
                                    <button
                                      type="button"
                                      className="v2-btn v2-btn--secondary"
                                      aria-expanded={expanded}
                                      onClick={() => setOpenCopyId(expanded ? null : copy.update_id)}
                                    >
                                      {expanded ? "Close draft" : "Open draft"}
                                    </button>
                                  </div>
                                </div>
                                {copy.reason && <p className="wc-meta">{copy.reason}</p>}
                                {expanded && (
                                  <div className="wc-email-slot" data-email-slot={copy.update_id}>
                                    {emailSlot ? (
                                      emailSlot.renderCopy({
                                        callId,
                                        dealId: deal.id,
                                        copy,
                                        viewer,
                                        onUpdated: onRefresh,
                                      })
                                    ) : (
                                      <p className="wc-meta">
                                        Saved draft ready for {copy.recipient_name} ({copy.address}).
                                      </p>
                                    )}
                                  </div>
                                )}
                              </li>
                            );
                          })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
