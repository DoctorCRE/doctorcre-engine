import { useMemo, useState } from "react";
import {
  partnerLabel,
  type WeeklyCallExcerpt,
  type WeeklyCallRosterDeal,
  type WeeklyExcerptCommand,
} from "./client.ts";
import { excerptTone } from "./tone.ts";

export type WeeklyExcerptsProps = {
  readonly excerpts: readonly WeeklyCallExcerpt[];
  readonly roster: readonly WeeklyCallRosterDeal[];
  readonly busy: boolean;
  readonly onDecide: (excerptId: string, command: WeeklyExcerptCommand) => Promise<void>;
};

type ExcerptFilter = "unresolved" | "filed" | "excluded" | "all";

function formatMs(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function excerptLocation(excerpt: WeeklyCallExcerpt): string {
  const parts: string[] = [];
  if (excerpt.start_ms !== null && excerpt.end_ms !== null) {
    parts.push(`${formatMs(excerpt.start_ms)}–${formatMs(excerpt.end_ms)}`);
  } else if (excerpt.paragraph !== null) {
    parts.push(`Paragraph ${excerpt.paragraph}`);
  } else {
    parts.push(`Characters ${excerpt.start_offset}–${excerpt.end_offset}`);
  }
  parts.push(excerpt.speaker?.trim() || "Unknown speaker");
  return parts.join(" · ");
}

function splitPoints(text: string): readonly number[] {
  const points = new Set<number>();
  for (const match of text.matchAll(/[.!?;]\s+/g)) {
    const at = (match.index ?? 0) + match[0].length;
    if (at > 0 && at < text.length) points.add(at);
  }
  const midpoint = Math.floor(text.length / 2);
  if (midpoint > 0 && midpoint < text.length) {
    const spaceAfter = text.indexOf(" ", midpoint);
    const spaceBefore = text.lastIndexOf(" ", midpoint);
    const chosen =
      spaceAfter > 0 && spaceAfter < text.length ? spaceAfter + 1 : spaceBefore > 0 ? spaceBefore + 1 : midpoint;
    if (chosen > 0 && chosen < text.length) points.add(chosen);
  }
  return [...points].sort((a, b) => a - b);
}

function statusBadgeLabel(status: WeeklyCallExcerpt["status"]): string {
  if (status === "proposed") return "Proposed";
  if (status === "unassigned") return "Needs deal";
  if (status === "filed") return "Filed";
  return "Excluded";
}

function ExcerptItem({
  excerpt,
  activeDeals,
  dealById,
  busy,
  onDecide,
}: {
  readonly excerpt: WeeklyCallExcerpt;
  readonly activeDeals: readonly WeeklyCallRosterDeal[];
  readonly dealById: ReadonlyMap<string, WeeklyCallRosterDeal>;
  readonly busy: boolean;
  readonly onDecide: (excerptId: string, command: WeeklyExcerptCommand) => Promise<void>;
}) {
  const initialSelection =
    excerpt.proposed_deal_id && dealById.get(excerpt.proposed_deal_id)?.active
      ? excerpt.proposed_deal_id
      : excerpt.candidate_deal_ids.length === 1 && dealById.get(excerpt.candidate_deal_ids[0] ?? "")?.active
        ? (excerpt.candidate_deal_ids[0] ?? "")
        : "";

  const [selectedDealId, setSelectedDealId] = useState(initialSelection);
  const [moving, setMoving] = useState(false);
  const [moveDealId, setMoveDealId] = useState("");
  const [splitting, setSplitting] = useState(false);
  const points = useMemo(() => splitPoints(excerpt.text), [excerpt.text]);
  const [splitRel, setSplitRel] = useState<number>(() => points[0] ?? Math.max(1, Math.floor(excerpt.text.length / 2)));

  const unresolved = excerpt.status === "proposed" || excerpt.status === "unassigned";
  const filedDeal = excerpt.deal_id ? dealById.get(excerpt.deal_id) : undefined;
  const proposedDeal = excerpt.proposed_deal_id ? dealById.get(excerpt.proposed_deal_id) : undefined;
  const candidates = excerpt.candidate_deal_ids
    .map((id) => dealById.get(id))
    .filter((deal): deal is WeeklyCallRosterDeal => Boolean(deal?.active));

  const validSelected = Boolean(selectedDealId && dealById.get(selectedDealId)?.active);
  const validMoveTarget = Boolean(moveDealId && moveDealId !== excerpt.deal_id && dealById.get(moveDealId)?.active);
  const canSplit = excerpt.text.length >= 2 && splitRel > 0 && splitRel < excerpt.text.length;

  async function submit(command: WeeklyExcerptCommand) {
    await onDecide(excerpt.id, command);
    setMoving(false);
    setSplitting(false);
  }

  return (
    <li className="wc-excerpt-card" data-excerpt-id={excerpt.id} data-status={excerpt.status}>
      <div className="wc-excerpt-head">
        <span className="wc-meta">{excerptLocation(excerpt)}</span>
        <span className="wc-pill" data-tone={excerptTone[excerpt.status]}>{statusBadgeLabel(excerpt.status)}</span>
      </div>

      <blockquote className="wc-excerpt-quote">{excerpt.text}</blockquote>

      {excerpt.evidence && <p className="wc-excerpt-evidence">{excerpt.evidence}</p>}

      {proposedDeal && !proposedDeal.active && unresolved && (
        <p className="wc-inline-warn" role="status">
          {proposedDeal.name} is {proposedDeal.unavailable_reason?.toLowerCase() ?? "unavailable"} and cannot take new
          attribution.
        </p>
      )}

      {unresolved && (
        <div className="wc-excerpt-resolve">
          {candidates.length > 0 && (
            <fieldset className="wc-chip-row wc-fieldset" aria-label="Candidate deals">
              {candidates.map((deal) => (
                <button
                  key={deal.id}
                  type="button"
                  className="v2-btn v2-btn--secondary wc-chip-btn"
                  aria-pressed={selectedDealId === deal.id}
                  disabled={busy}
                  onClick={() => setSelectedDealId(deal.id)}
                >
                  {deal.name}
                </button>
              ))}
            </fieldset>
          )}

          <div className="wc-excerpt-controls">
            <label className="wc-select-field">
              <span className="wc-field-label">Assign to deal</span>
              <select
                className="wc-select"
                value={selectedDealId}
                disabled={busy}
                onChange={(event) => setSelectedDealId(event.currentTarget.value)}
              >
                <option value="">Select active deal…</option>
                {activeDeals.map((deal) => (
                  <option key={deal.id} value={deal.id}>
                    {deal.name} ({partnerLabel(deal.owner)})
                  </option>
                ))}
              </select>
            </label>

            <div className="wc-action-row">
              <button
                type="button"
                className="v2-btn v2-btn--primary"
                disabled={busy || !validSelected}
                onClick={() =>
                  void submit({
                    decision: "confirm",
                    deal_id: selectedDealId,
                    revision: excerpt.revision,
                    idempotency_key: crypto.randomUUID(),
                  })
                }
              >
                Confirm
              </button>
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                disabled={busy || excerpt.text.length < 2}
                aria-expanded={splitting}
                onClick={() => setSplitting((open) => !open)}
              >
                Split
              </button>
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                disabled={busy}
                onClick={() =>
                  void submit({
                    decision: "exclude",
                    revision: excerpt.revision,
                    idempotency_key: crypto.randomUUID(),
                  })
                }
              >
                Exclude
              </button>
            </div>
          </div>

          {splitting && (
            <div className="wc-subpanel">
              <label className="wc-select-field">
                <span className="wc-field-label">
                  Split position ({splitRel} of {excerpt.text.length})
                </span>
                <input
                  type="range"
                  min={1}
                  max={Math.max(1, excerpt.text.length - 1)}
                  value={splitRel}
                  disabled={busy}
                  onChange={(event) => setSplitRel(Number(event.currentTarget.value))}
                />
              </label>
              <div className="wc-split-preview">
                <div>
                  <span className="wc-field-label">First excerpt</span>
                  <p className="wc-split-text">{excerpt.text.slice(0, splitRel).trim()}</p>
                </div>
                <div>
                  <span className="wc-field-label">Second excerpt</span>
                  <p className="wc-split-text">{excerpt.text.slice(splitRel).trim()}</p>
                </div>
              </div>
              <div className="wc-action-row">
                <button
                  type="button"
                  className="v2-btn v2-btn--primary"
                  disabled={busy || !canSplit}
                  onClick={() =>
                    void submit({
                      decision: "split",
                      at: excerpt.start_offset + splitRel,
                      revision: excerpt.revision,
                      idempotency_key: crypto.randomUUID(),
                    })
                  }
                >
                  Apply split
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  disabled={busy}
                  onClick={() => setSplitting(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {excerpt.status === "filed" && (
        <div className="wc-excerpt-filed">
          <p className="wc-meta">
            Filed on <strong>{filedDeal?.name ?? "Deal"}</strong>
            {excerpt.decided_by ? ` by ${partnerLabel(excerpt.decided_by)}` : ""}
          </p>
          <div className="wc-action-row">
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy}
              aria-expanded={moving}
              onClick={() => setMoving((open) => !open)}
            >
              Move
            </button>
          </div>
          {moving && (
            <div className="wc-subpanel">
              <p className="wc-meta">
                Correcting a filed excerpt updates both affected deals and invalidates stale draft bases.
              </p>
              <label className="wc-select-field">
                <span className="wc-field-label">Correct deal</span>
                <select
                  className="wc-select"
                  value={moveDealId}
                  disabled={busy}
                  onChange={(event) => setMoveDealId(event.currentTarget.value)}
                >
                  <option value="">Choose replacement deal…</option>
                  {activeDeals
                    .filter((deal) => deal.id !== excerpt.deal_id)
                    .map((deal) => (
                      <option key={deal.id} value={deal.id}>
                        {deal.name} ({partnerLabel(deal.owner)})
                      </option>
                    ))}
                </select>
              </label>
              <div className="wc-action-row">
                <button
                  type="button"
                  className="v2-btn v2-btn--primary"
                  disabled={busy || !validMoveTarget}
                  onClick={() =>
                    void submit({
                      decision: "correct",
                      deal_id: moveDealId,
                      revision: excerpt.revision,
                      idempotency_key: crypto.randomUUID(),
                    })
                  }
                >
                  Save correction
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  disabled={busy}
                  onClick={() => setMoving(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {excerpt.status === "excluded" && <p className="wc-meta">Excluded · Stays internal</p>}
    </li>
  );
}

export function WeeklyExcerpts({ excerpts, roster, busy, onDecide }: WeeklyExcerptsProps) {
  const [filter, setFilter] = useState<ExcerptFilter>("unresolved");
  const dealById = useMemo(() => new Map(roster.map((deal) => [deal.id, deal])), [roster]);
  const activeDeals = useMemo(() => roster.filter((deal) => deal.active), [roster]);

  const counts = useMemo(() => {
    let unresolved = 0;
    let filed = 0;
    let excluded = 0;
    for (const excerpt of excerpts) {
      if (excerpt.status === "proposed" || excerpt.status === "unassigned") unresolved += 1;
      else if (excerpt.status === "filed") filed += 1;
      else excluded += 1;
    }
    return { unresolved, filed, excluded, all: excerpts.length };
  }, [excerpts]);

  const visible = useMemo(
    () =>
      excerpts.filter((excerpt) => {
        if (filter === "unresolved") return excerpt.status === "proposed" || excerpt.status === "unassigned";
        if (filter === "filed") return excerpt.status === "filed";
        if (filter === "excluded") return excerpt.status === "excluded";
        return true;
      }),
    [excerpts, filter],
  );

  return (
    <section className="wc-section" aria-label="Review excerpts">
      <div className="wc-section-head">
        <div>
          <h2 className="wc-section-title">Review excerpts</h2>
          <p className="wc-meta">
            {counts.unresolved === 0
              ? "All excerpts resolved."
              : `${counts.unresolved} unresolved · Unresolved excerpts stay internal until confirmed or excluded.`}
          </p>
        </div>

        <fieldset className="v2-segmented wc-fieldset" aria-label="Filter excerpts">
          {(
            [
              ["unresolved", `Needs review (${counts.unresolved})`],
              ["filed", `Filed (${counts.filed})`],
              ["excluded", `Excluded (${counts.excluded})`],
              ["all", `All (${counts.all})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="v2-segment"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      {visible.length === 0 ? (
        <p className="wc-empty">
          {excerpts.length === 0 ? "No excerpts extracted yet." : "No excerpts match this filter."}
        </p>
      ) : (
        <ol className="wc-excerpt-list">
          {visible.map((excerpt) => (
            <ExcerptItem
              key={`${excerpt.id}:${excerpt.revision}`}
              excerpt={excerpt}
              activeDeals={activeDeals}
              dealById={dealById}
              busy={busy}
              onDecide={onDecide}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
