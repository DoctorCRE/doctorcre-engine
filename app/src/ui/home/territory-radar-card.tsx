import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  RADAR_APP_PATH,
  RADAR_CONFIDENCE_LABELS,
  RADAR_PARTNER_STATE_LABELS,
  RADAR_STAGE_LABELS,
  type RadarCard,
  type RadarCorridor,
} from "../../../../shared/territory-radar-wire.ts";
import { createRadarClient, type RadarClient, type RadarOutcome } from "../territory-radar/client.ts";
import {
  corridorLabel,
  formatCentralDateTime,
  formatWeekOf,
  type RadarSnapshotView,
  radarCardVisible,
  radarCollapsedKey,
} from "../territory-radar/model.ts";
import { DisclosureChevron, OpenArrow } from "./board-snapshot.tsx";

const RADAR_QUERY_KEY = ["home-territory-radar"] as const;
const HIGHLIGHTS = 3;
const defaultClient = createRadarClient();

type CardRead = Exclude<RadarOutcome<RadarSnapshotView>, { kind: "unavailable" } | { kind: "refused" }>;
type CollapseStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const itemHref = (card: RadarCard) => `${RADAR_APP_PATH}?${new URLSearchParams({ item: card.item_id })}`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

type Headline = { title: string; corridor: RadarCorridor; card: RadarCard };

/** The Weekly Edition's written headlines, each opening its first live signal; raw signal titles only without one. */
function headlines({ edition, top }: RadarSnapshotView): Headline[] {
  const stories = edition ? [...(edition.lead_story ? [edition.lead_story] : []), ...edition.briefs] : [];
  const written = stories.flatMap(({ headline, corridor, sources }) => {
    const card = sources.find(({ my_state }) => my_state !== "dismissed");
    return card ? [{ title: headline, corridor, card }] : [];
  });
  const shown = written.length ? written : top.map((card) => ({ title: card.title, corridor: card.corridor, card }));
  return shown.slice(0, HIGHLIGHTS);
}

function Highlight({ title, corridor, card }: Headline) {
  const state = card.my_state === "pinned" || card.my_state === "watching" ? card.my_state : null;
  return (
    <li>
      <a className="v2-row home-radar-row" href={itemHref(card)}>
        <span className="v2-row-meta">
          <span className="v2-tag">{corridorLabel(corridor)}</span>
          {card.previous_stage && (
            <span className="v2-tag" data-status="info">
              Moved from {RADAR_STAGE_LABELS[card.previous_stage]}
            </span>
          )}
        </span>
        <span className="v2-row-title">{title}</span>
        <span className="v2-row-meta">
          <span>{RADAR_CONFIDENCE_LABELS[card.confidence]}</span>
          {state && <span className="v2-tag">{RADAR_PARTNER_STATE_LABELS[state]}</span>}
        </span>
      </a>
    </li>
  );
}

function RadarBody({ snapshot }: { snapshot: RadarSnapshotView }) {
  const { collector, counts, top } = snapshot;
  const finished = formatCentralDateTime(collector.last_run_finished_at);
  return (
    <>
      {collector.missing && (
        <p className="home-radar-warning" data-status="warn">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Sunday harvest did not report on schedule{finished && `. Last finished ${finished}`}</span>
        </p>
      )}
      <p className="home-radar-week">
        <span>{formatWeekOf(snapshot.week_of)}</span>
        {top.length > 0 && <span className="v2-tag">Top Don't-Miss {top.length}</span>}
      </p>
      {counts.stories === 0 ? (
        <>
          <p className="home-read-message">Quiet week — no new signals</p>
          <a className="v2-btn v2-btn--quiet home-radar-link" href={`${RADAR_APP_PATH}?view=all`}>
            Browse All Signals
          </a>
        </>
      ) : (
        <>
          <p className="home-read-message">
            {plural(counts.stories, "story", "stories")} · {counts.stage_changes} moved stage
          </p>
          {top.length > 0 && (
            <ul className="home-radar-list">
              {headlines(snapshot).map((headline) => (
                <Highlight key={headline.card.item_id} {...headline} />
              ))}
            </ul>
          )}
          <a className="v2-btn v2-btn--primary home-radar-open" href={RADAR_APP_PATH}>
            Open Territory Radar
          </a>
        </>
      )}
    </>
  );
}

/**
 * The Monday Morning Territory Radar card: shown Monday 06:30 through Wednesday, read on its own so a missing
 * or failed snapshot never holds up another Home tile, and gone for good once the session ends.
 */
export function TerritoryRadarHomeCard({
  enabled,
  client = defaultClient,
  now = () => new Date(),
  events,
  storage,
}: {
  enabled: boolean;
  client?: RadarClient;
  now?: () => Date;
  events?: EventTarget;
  storage?: CollapseStore;
}) {
  const cache = useQueryClient();
  const bodyId = useId();
  const [retired, setRetired] = useState(false);
  const retiredRef = useRef(false);
  const [, redraw] = useState(0);
  const visible = enabled && radarCardVisible(now());

  const retire = useCallback(() => {
    if (retiredRef.current) return;
    retiredRef.current = true;
    setRetired(true);
    void cache.cancelQueries({ queryKey: RADAR_QUERY_KEY });
    cache.removeQueries({ queryKey: RADAR_QUERY_KEY });
  }, [cache]);

  useEffect(() => {
    const target = events ?? window;
    target.addEventListener("doctorcre-session-invalidated", retire);
    return () => target.removeEventListener("doctorcre-session-invalidated", retire);
  }, [events, retire]);

  const read = useQuery({
    queryKey: RADAR_QUERY_KEY,
    queryFn: async ({ signal }): Promise<CardRead> => {
      const outcome = await client.snapshot(signal);
      // A read that lands after sign-out is dropped so private choices never repaint.
      if (retiredRef.current) throw Error("Territory Radar retired");
      if (outcome.kind === "unavailable" || outcome.kind === "refused") throw Error("Territory Radar unavailable");
      return outcome;
    },
    enabled: visible && !retired,
  });
  const outcome = read.data?.kind;
  useEffect(() => {
    if (outcome === "unauthenticated") retire();
  }, [outcome, retire]);

  if (!visible || retired || outcome === "unauthenticated" || outcome === "not_found") return null;
  const snapshot = read.data?.kind === "ok" ? read.data.data : null;
  if (!snapshot && !read.isError) return null;

  const store = storage ?? sessionStorage;
  const collapseKey = snapshot ? radarCollapsedKey(snapshot.week_of) : null;
  const collapsed = collapseKey !== null && store.getItem(collapseKey) === "1";
  const toggle = () => {
    if (!collapseKey) return;
    if (collapsed) store.removeItem(collapseKey);
    else store.setItem(collapseKey, "1");
    redraw((tick) => tick + 1);
  };
  const retry = (
    <button
      type="button"
      className="v2-btn v2-btn--secondary home-radar-retry"
      disabled={read.isFetching}
      onClick={() => void read.refetch()}
    >
      Retry
    </button>
  );

  return (
    <section className="home-snapshot home-radar" aria-label="Territory Radar" data-collapsed={collapsed || undefined}>
      <div className="home-radar-head">
        <h2>
          <a className="v2-btn v2-btn--quiet" href={RADAR_APP_PATH}>
            Territory Radar
            <OpenArrow />
          </a>
        </h2>
        {collapseKey && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet v2-btn--icon home-radar-toggle"
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            aria-label={collapsed ? "Expand Territory Radar" : "Collapse Territory Radar"}
            onClick={toggle}
          >
            <DisclosureChevron />
          </button>
        )}
      </div>
      <div id={bodyId} className="home-radar-body" hidden={collapsed}>
        {snapshot ? (
          <RadarBody snapshot={snapshot} />
        ) : (
          <p className="home-read-message" role="status">
            Territory Radar unavailable.
          </p>
        )}
        {snapshot && read.isError && (
          <p className="home-read-message" role="status">
            Radar snapshot may be out of date.
          </p>
        )}
        {read.isError && retry}
      </div>
    </section>
  );
}
