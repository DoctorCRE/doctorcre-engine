import {
  RADAR_CATEGORY_LABELS,
  RADAR_CONFIDENCE_LABELS,
  RADAR_CORRIDOR_LIMIT,
  RADAR_CORRIDORS,
  RADAR_PARTNER_STATE_LABELS,
  RADAR_RUMOR_LIMIT,
  RADAR_STAGE_LABELS,
  RADAR_TOP_PICKS,
  type RadarCard,
  type RadarConfidence,
  type RadarCorridor,
} from "../../../../shared/territory-radar-wire.ts";
import {
  corridorLabel,
  formatCentralDate,
  formatCentralDateTime,
  formatWeekOf,
  type RadarSignal,
  signalFromCard,
} from "./model.ts";
import type { RadarSessionState } from "./session-store.ts";

const CONFIDENCE_STATUS: Record<RadarConfidence, "ok" | "info" | "warn"> = {
  official: "ok",
  reported: "info",
  rumor: "warn",
};

/** Confidence carries a distinct glyph shape and its label, never colour alone. */
export function ConfidenceTag({ confidence }: { confidence: RadarConfidence }) {
  return (
    <span className="v2-tag radar-confidence" data-status={CONFIDENCE_STATUS[confidence]}>
      <span className="v2-status-glyph" aria-hidden="true" />
      {confidence === "rumor" ? "Unconfirmed rumor" : RADAR_CONFIDENCE_LABELS[confidence]}
    </span>
  );
}

export function SignalBadges({ signal }: { signal: RadarSignal }) {
  return (
    <span className="radar-badges">
      <span className="v2-tag">{RADAR_STAGE_LABELS[signal.stage]}</span>
      {signal.previous_stage && signal.previous_stage !== signal.stage && (
        <span className="v2-tag radar-moved" data-status="info">
          Moved from {RADAR_STAGE_LABELS[signal.previous_stage]}
        </span>
      )}
      <ConfidenceTag confidence={signal.confidence} />
      {signal.corroborations ? <span className="v2-tag">+{signal.corroborations} sources</span> : null}
      {signal.my_state && signal.my_state !== "dismissed" && (
        <span className="v2-tag radar-mine" data-state={signal.my_state}>
          {RADAR_PARTNER_STATE_LABELS[signal.my_state]}
        </span>
      )}
    </span>
  );
}

export type OpenSignal = (id: string) => void;

function SignalCard({
  signal,
  rank,
  selected,
  onOpen,
}: {
  signal: RadarSignal;
  rank?: number;
  selected: boolean;
  onOpen: OpenSignal;
}) {
  const published = formatCentralDate(signal.published_at);
  return (
    <button
      type="button"
      className={selected ? "v2-card radar-card is-selected" : "v2-card radar-card"}
      data-signal-id={signal.id}
      data-rumor={signal.confidence === "rumor" ? "" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={() => onOpen(signal.id)}
    >
      <span className="radar-card-head">
        {rank !== undefined && (
          <span className="radar-rank" aria-hidden="true">
            {rank}
          </span>
        )}
        <span className="v2-card-title">{signal.title}</span>
      </span>
      <span className="radar-card-place">
        {corridorLabel(signal.corridor)} · {RADAR_CATEGORY_LABELS[signal.category]}
      </span>
      <SignalBadges signal={signal} />
      <span className="v2-card-meta">
        <span>{signal.source_name}</span>
        {published && <span>{published}</span>}
      </span>
    </button>
  );
}

const visible = (cards: RadarCard[]) => cards.filter(({ my_state }) => my_state !== "dismissed");
const corridorOrder = (corridor: RadarCorridor) => RADAR_CORRIDORS.findIndex((entry) => entry.corridor === corridor);

function CardList({
  cards,
  ranked = false,
  selectedId,
  onOpen,
}: {
  cards: RadarCard[];
  ranked?: boolean;
  selectedId: string | null;
  onOpen: OpenSignal;
}) {
  return (
    <ol className="radar-cards">
      {cards.map((card, index) => (
        <li key={card.item_id}>
          <SignalCard
            signal={signalFromCard(card)}
            selected={card.item_id === selectedId}
            onOpen={onOpen}
            {...(ranked ? { rank: index + 1 } : {})}
          />
        </li>
      ))}
    </ol>
  );
}

export function SnapshotView({
  snapshot,
  selectedId,
  onOpen,
  onCorridorMore,
  onBrowseAll,
  onReload,
}: {
  snapshot: RadarSessionState["snapshot"];
  selectedId: string | null;
  onOpen: OpenSignal;
  onCorridorMore: (corridor: RadarCorridor) => void;
  onBrowseAll: () => void;
  onReload: () => void;
}) {
  const { data, read, absent } = snapshot;
  if (!data) {
    if (absent)
      return (
        <div className="radar-state">
          <p>No weekly snapshot yet — check All Signals to browse live signals.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onBrowseAll}>
            Browse All Signals
          </button>
        </div>
      );
    if (read === "unavailable")
      return (
        <div className="radar-banner" data-status="danger" role="alert">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Weekly snapshot unavailable.</span>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
            Try again
          </button>
        </div>
      );
    return (
      <p className="radar-state" aria-busy="true">
        Loading this week's snapshot…
      </p>
    );
  }
  const top = visible(data.top).slice(0, RADAR_TOP_PICKS);
  const corridors = [...data.corridors]
    .sort((left, right) => corridorOrder(left.corridor) - corridorOrder(right.corridor))
    .map((corridor) => ({ ...corridor, items: visible(corridor.items).slice(0, RADAR_CORRIDOR_LIMIT) }))
    .filter(({ items, more }) => items.length > 0 || more > 0);
  const rumors = visible(data.rumor_watch).slice(0, RADAR_RUMOR_LIMIT);
  const lastRun = formatCentralDateTime(data.collector.last_run_finished_at);
  return (
    <div className="radar-snapshot">
      <header className="radar-week">
        <h2>{formatWeekOf(data.week_of)}</h2>
        <p className="radar-muted">
          {data.counts.stories} {data.counts.stories === 1 ? "story" : "stories"} · {data.counts.stage_changes} moved
          stage
        </p>
      </header>
      {read === "unavailable" && (
        <div className="radar-banner" data-status="danger" role="alert">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Weekly snapshot may be out of date.</span>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
            Try again
          </button>
        </div>
      )}
      {data.collector.missing && (
        <p className="radar-banner" data-status="warn" role="note">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>
            Sunday harvest did not report on schedule.{lastRun ? ` Last finished ${lastRun}.` : ""} Signals from the
            last completed run are shown.
          </span>
        </p>
      )}
      {data.counts.stories === 0 ? (
        <div className="radar-state">
          <p>Quiet week — no new development signals in this week's window.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onBrowseAll}>
            Browse All Signals
          </button>
        </div>
      ) : null}
      {top.length > 0 && (
        <section className="radar-section" aria-labelledby="radar-top-heading">
          <h3 id="radar-top-heading">Top Don't-Miss</h3>
          <CardList cards={top} ranked selectedId={selectedId} onOpen={onOpen} />
        </section>
      )}
      {corridors.length > 0 && (
        <section className="radar-section" aria-labelledby="radar-corridor-heading">
          <h3 id="radar-corridor-heading">By Corridor</h3>
          {corridors.map((corridor) => (
            <section
              key={corridor.corridor}
              className="radar-corridor"
              aria-labelledby={`radar-corridor-${corridor.corridor}`}
            >
              <h4 id={`radar-corridor-${corridor.corridor}`}>
                {corridor.label}
                {corridor.group === "extended" && <span className="radar-muted"> · Extended</span>}
              </h4>
              <CardList cards={corridor.items} selectedId={selectedId} onOpen={onOpen} />
              {corridor.more > 0 && (
                <button
                  type="button"
                  className="v2-btn v2-btn--ghost radar-more"
                  onClick={() => onCorridorMore(corridor.corridor)}
                >
                  View {corridor.more} more in All Signals
                </button>
              )}
            </section>
          ))}
        </section>
      )}
      {rumors.length > 0 && (
        <section className="radar-section radar-rumors" aria-labelledby="radar-rumor-heading">
          <h3 id="radar-rumor-heading">Rumor Watch</h3>
          <p className="radar-banner" data-status="warn" role="note">
            <span className="v2-status-glyph" aria-hidden="true" />
            <span>Unconfirmed — rumors are unverified talk, not official filings or reported news.</span>
          </p>
          <CardList cards={rumors} selectedId={selectedId} onOpen={onOpen} />
        </section>
      )}
    </div>
  );
}
