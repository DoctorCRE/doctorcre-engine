import {
  RADAR_CONFIDENCE_LABELS,
  RADAR_PARTNER_STATE_LABELS,
  RADAR_STAGE_LABELS,
  type RadarCard,
  type RadarConfidence,
  type RadarCorridor,
  type RadarEditionRead,
  type RadarEditionStory,
} from "../../../../shared/territory-radar-wire.ts";
import { corridorLabel, formatCentralDateTime, type RadarSignal } from "./model.ts";
import type { RadarSessionState } from "./session-store.ts";
import { formatWeekOf, formatWeekOfYear } from "./week.ts";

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

export type StoryOrigin = {
  section: "front" | "dispatch" | "rumor";
  corridor: RadarCorridor;
  headline: string;
  writeup: string;
};

export type OpenSignal = (id: string, context?: { story?: StoryOrigin; opener?: HTMLElement | null }) => void;

type Sourced = { sources: RadarCard[] };
type StoryEntry = Sourced & { corridor: RadarCorridor; headline: string; writeup: string };
type StoryActions = {
  selectedId: string | null;
  onOpen: OpenSignal;
};

const storyOrigin = (section: StoryOrigin["section"], story: StoryEntry): StoryOrigin => ({
  section,
  corridor: story.corridor,
  headline: story.headline,
  writeup: story.writeup,
});

const sameStory = (story: StoryOrigin, target: StoryOrigin) =>
  story.section === target.section &&
  story.corridor === target.corridor &&
  story.headline === target.headline &&
  story.writeup === target.writeup;

const MATCH_KINDS = { space_need: "Space need", renewal: "Client renewal", lead: "Lead" };

/** Removes broker-listing reference tags like "(PARAGON, code X)" from compact match pills. */
function matchPillName(name: string): string {
  const cleaned = name
    .replace(/\s*\([^)]*(?:\bcode\b|\bref\.?\b|\blisting\s*#)[^)]*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || name;
}

/** A story stays in the paper while the partner still sees one of its sources. */
function visibleStories<Story extends Sourced>(stories: Story[]): Story[] {
  return stories.flatMap((story) => {
    const sources = story.sources.filter(({ my_state }) => my_state !== "dismissed");
    return sources.length ? [{ ...story, sources }] : [];
  });
}

/** The other sources the partner still sees in the paper story that cites a signal, so each opens on its own. */
export function otherSources(
  edition: RadarEditionRead | undefined,
  itemId: string,
  origin?: StoryOrigin | null,
): RadarCard[] {
  if (!edition) return [];
  const visible = [
    ...visibleStories([...(edition.lead_story ? [edition.lead_story] : []), ...edition.briefs]).map((story) => ({
      ...storyOrigin("front", story),
      sources: story.sources,
    })),
    ...visibleStories(edition.corridor_dispatches).map((story) => ({
      ...storyOrigin("dispatch", story),
      sources: story.sources,
    })),
    ...visibleStories(edition.rumor_mill).map((story) => ({
      ...storyOrigin("rumor", story),
      sources: story.sources,
    })),
  ];
  const matched = origin ? visible.find((story) => sameStory(story, origin)) : undefined;
  const citesItem = (story: Sourced) => story.sources.some(({ item_id }) => item_id === itemId);
  const story = matched && (citesItem(matched) || !visible.some(citesItem)) ? matched : visible.find(citesItem);
  return story?.sources.filter(({ item_id }) => item_id !== itemId) ?? [];
}

function StoryMatches({ sources }: Sourced) {
  const targets = [
    ...new Map(
      sources.flatMap(({ live_matches }) =>
        (live_matches?.targets ?? []).map((target) => [`${target.kind}:${target.id}`, target] as const),
      ),
    ).values(),
  ];
  if (!targets.length) return null;
  return (
    <ul className="radar-story-matches" aria-label="Possible matches">
      {targets.map(({ kind, id, name }) => (
        <li key={`${kind}:${id}`}>
          <span className="v2-tag" data-status="info">
            <span className="v2-status-glyph" aria-hidden="true" />
            {MATCH_KINDS[kind]} · {matchPillName(name)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The story's one control opens its first source in the reading pane, where Watch, Pin, Ask Doc and the other sources live. */
function StoryAction({ sources, story, onOpen }: Sourced & { story: StoryOrigin } & Pick<StoryActions, "onOpen">) {
  const [primary] = sources;
  if (!primary) return null;
  const mine = primary.my_state === "dismissed" ? null : primary.my_state;
  return (
    <div className="radar-story-actions">
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        data-signal-id={primary.item_id}
        onClick={(event) => onOpen(primary.item_id, { story, opener: event.currentTarget })}
      >
        Read source &amp; matches
      </button>
      {mine && (
        <span className="v2-tag radar-mine" data-state={mine}>
          {RADAR_PARTNER_STATE_LABELS[mine]}
        </span>
      )}
    </div>
  );
}

const cites = (sources: RadarCard[], selectedId: string | null) =>
  sources.some(({ item_id }) => item_id === selectedId);

function FrontPageStory({
  story,
  lead = false,
  whyLabel,
  selectedId,
  onOpen,
}: { story: RadarEditionStory & Sourced; lead?: boolean; whyLabel: string } & StoryActions) {
  const Headline = lead ? "h3" : "h4";
  return (
    <article
      className={`${lead ? "radar-story radar-lead" : "radar-story"}${cites(story.sources, selectedId) ? " is-selected" : ""}`}
    >
      <p className="radar-kicker">{story.kicker}</p>
      <Headline className="radar-headline">{story.headline}</Headline>
      <p className="radar-writeup">{story.writeup}</p>
      <p className="radar-why">
        <span className="radar-why-label">{whyLabel}</span> {story.why_it_matters}
      </p>
      <StoryMatches sources={story.sources} />
      <StoryAction sources={story.sources} story={storyOrigin("front", story)} onOpen={onOpen} />
    </article>
  );
}

function SnapshotBanners({ data, read, onReload }: { data: RadarSnapshotData; read: string; onReload: () => void }) {
  const lastRun = formatCentralDateTime(data.collector.last_run_finished_at);
  return (
    <>
      {read === "unavailable" && (
        <div className="radar-banner" data-status="danger" role="alert">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Weekly Edition may be out of date.</span>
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
    </>
  );
}

type RadarSnapshotData = NonNullable<RadarSessionState["snapshot"]["data"]>;

function Paper({
  edition,
  onCorridorMore,
  ...actions
}: { edition: RadarEditionRead; onCorridorMore: (corridor: RadarCorridor) => void } & StoryActions) {
  const [lead, ...briefs] = visibleStories([...(edition.lead_story ? [edition.lead_story] : []), ...edition.briefs]);
  const dispatches = visibleStories(edition.corridor_dispatches);
  const rumors = visibleStories(edition.rumor_mill);
  // A laid-out paper's note names the next public step; an edited one says why the story matters.
  const whyLabel = edition.composed_by === "editorial" ? "Why it matters" : "What to watch";
  return (
    <>
      {lead && (
        <section className="radar-paper-section" aria-labelledby="radar-lead-heading">
          <h3 id="radar-lead-heading" className="radar-section-label">
            Lead Story
          </h3>
          <FrontPageStory story={lead} lead whyLabel={whyLabel} {...actions} />
        </section>
      )}
      {briefs.length > 0 && (
        <section className="radar-paper-section" aria-labelledby="radar-briefs-heading">
          <h3 id="radar-briefs-heading" className="radar-section-label">
            Front-Page Briefs
          </h3>
          <ol className="radar-briefs">
            {briefs.map((story) => (
              <li key={story.sources[0]?.item_id ?? story.headline}>
                <FrontPageStory story={story} whyLabel={whyLabel} {...actions} />
              </li>
            ))}
          </ol>
        </section>
      )}
      {dispatches.length > 0 && (
        <section className="radar-paper-section" aria-labelledby="radar-dispatch-heading">
          <h3 id="radar-dispatch-heading" className="radar-section-label">
            Corridor Dispatches
          </h3>
          {dispatches.map((dispatch) => (
            <article
              key={dispatch.corridor}
              className={cites(dispatch.sources, actions.selectedId) ? "radar-dispatch is-selected" : "radar-dispatch"}
              aria-labelledby={`radar-dispatch-${dispatch.corridor}`}
            >
              <p className="radar-kicker">{corridorLabel(dispatch.corridor)}</p>
              <h4 id={`radar-dispatch-${dispatch.corridor}`} className="radar-headline">
                {dispatch.headline}
              </h4>
              <p className="radar-writeup">{dispatch.writeup}</p>
              <StoryMatches sources={dispatch.sources} />
              <details className="radar-dispatch-sources">
                <summary>
                  {dispatch.sources.length} {dispatch.sources.length === 1 ? "signal" : "signals"} in this dispatch
                </summary>
                <ul aria-label="Signals in this dispatch">
                  {dispatch.sources.map((card) => (
                    <li key={card.item_id}>
                      <button
                        type="button"
                        className="v2-btn v2-btn--ghost radar-story-source"
                        data-signal-id={card.item_id}
                        onClick={(event) =>
                          actions.onOpen(card.item_id, {
                            story: storyOrigin("dispatch", dispatch),
                            opener: event.currentTarget,
                          })
                        }
                      >
                        {card.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
              <button
                type="button"
                className="v2-btn v2-btn--ghost radar-more"
                onClick={() => onCorridorMore(dispatch.corridor)}
              >
                View all in All Signals
              </button>
            </article>
          ))}
        </section>
      )}
      {rumors.length > 0 && (
        <section className="radar-paper-section radar-rumors" aria-labelledby="radar-rumor-heading">
          <h3 id="radar-rumor-heading" className="radar-section-label">
            Rumor Mill
          </h3>
          <p className="radar-banner" data-status="warn" role="note">
            <span className="v2-status-glyph" aria-hidden="true" />
            <span>Unconfirmed: rumors are talk, not filings or reported news. Verify before acting.</span>
          </p>
          <ol className="radar-briefs">
            {rumors.map((rumor) => (
              <li key={rumor.sources[0]?.item_id ?? rumor.headline}>
                <article
                  className={
                    cites(rumor.sources, actions.selectedId)
                      ? "radar-story radar-rumor is-selected"
                      : "radar-story radar-rumor"
                  }
                  data-rumor=""
                >
                  <p className="radar-kicker">
                    <ConfidenceTag confidence="rumor" /> {corridorLabel(rumor.corridor)}
                  </p>
                  <h4 className="radar-headline">{rumor.headline}</h4>
                  <p className="radar-writeup">{rumor.writeup}</p>
                  <StoryMatches sources={rumor.sources} />
                  <StoryAction sources={rumor.sources} story={storyOrigin("rumor", rumor)} onOpen={actions.onOpen} />
                </article>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

/** A dated link whose issue the Engine has not stored: the date, a retry, and the two ways back to a paper. */
function MissingIssue({
  week,
  onReload,
  onLatest,
  onPastWeeks,
}: {
  week: string;
  onReload: () => void;
  onLatest: () => void;
  onPastWeeks: () => void;
}) {
  return (
    <section className="radar-state radar-missing" aria-labelledby="radar-missing-week">
      <h2 id="radar-missing-week">{formatWeekOfYear(week)}</h2>
      <p>This week's edition has not arrived yet.</p>
      <div className="radar-missing-actions">
        <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
          Try again
        </button>
        <button type="button" className="v2-btn v2-btn--ghost" onClick={onLatest}>
          Latest edition
        </button>
        <button type="button" className="v2-btn v2-btn--ghost" onClick={onPastWeeks}>
          Past weeks
        </button>
      </div>
    </section>
  );
}

export function SnapshotView({
  snapshot,
  archived,
  selectedId,
  onOpen,
  onCorridorMore,
  onBrowseAll,
  onReload,
  onLatest,
  onPastWeeks,
}: {
  snapshot: RadarSessionState["snapshot"];
  archived: boolean;
  onCorridorMore: (corridor: RadarCorridor) => void;
  onBrowseAll: () => void;
  onReload: () => void;
  onLatest: () => void;
  onPastWeeks: () => void;
} & StoryActions) {
  const { data, read, absent, week } = snapshot;
  if (!data) {
    if (read === "unavailable")
      return (
        <div className="radar-banner" data-status="danger" role="alert">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Weekly Edition unavailable.</span>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
            Try again
          </button>
        </div>
      );
    if (absent && week)
      return <MissingIssue week={week} onReload={onReload} onLatest={onLatest} onPastWeeks={onPastWeeks} />;
    if (absent)
      return (
        <div className="radar-state">
          <p>No Weekly Edition yet. All Signals has every live signal.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onBrowseAll}>
            Browse All Signals
          </button>
        </div>
      );
    return (
      <p className="radar-state" aria-busy="true">
        Loading this week's edition…
      </p>
    );
  }
  const { edition, counts } = data;
  return (
    <article className="radar-paper" aria-labelledby="radar-masthead-week">
      <header className="radar-masthead">
        <p className="radar-masthead-title">{edition?.masthead ?? "Weekly Edition"}</p>
        <h2 id="radar-masthead-week">{archived ? formatWeekOfYear(data.week_of) : formatWeekOf(data.week_of)}</h2>
        <p className="radar-muted">
          {counts.stories} {counts.stories === 1 ? "story" : "stories"} · {counts.stage_changes} moved stage
          {edition &&
            (edition.composed_by === "editorial" ? " · Edited by Doc" : " · Laid out from this week's signals")}
        </p>
        {archived && (
          <button type="button" className="v2-btn v2-btn--ghost" onClick={onLatest}>
            Latest edition
          </button>
        )}
      </header>
      <SnapshotBanners data={data} read={read} onReload={onReload} />
      {edition?.editors_note && (
        <section className="radar-editors-note" aria-labelledby="radar-note-heading">
          <h3 id="radar-note-heading" className="radar-section-label">
            Editor's Note
          </h3>
          <p>{edition.editors_note}</p>
        </section>
      )}
      {counts.stories === 0 && (
        <div className="radar-state">
          <p>Quiet week — no new signals.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onBrowseAll}>
            Browse All Signals
          </button>
        </div>
      )}
      {edition && <Paper edition={edition} selectedId={selectedId} onOpen={onOpen} onCorridorMore={onCorridorMore} />}
    </article>
  );
}
