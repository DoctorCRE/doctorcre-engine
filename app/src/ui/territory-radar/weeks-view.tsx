import type { MouseEvent } from "react";
import type { RadarSessionState } from "./session-store.ts";
import { formatWeekOf, weeklyEditionHref } from "./week.ts";

const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Every stored Weekly Edition, newest first; each row reopens that week's paper. */
export function WeeksView({
  weeks,
  shown,
  onWeek,
  onReload,
}: {
  weeks: RadarSessionState["weeks"];
  shown: string | null;
  onWeek: (week: string) => void;
  onReload: () => void;
}) {
  const { data, read } = weeks;
  if (!data) {
    if (read === "unavailable")
      return (
        <div className="radar-banner" data-status="danger" role="alert">
          <span className="v2-status-glyph" aria-hidden="true" />
          <span>Past weeks unavailable.</span>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
            Try again
          </button>
        </div>
      );
    return (
      <p className="radar-state" aria-busy="true">
        Loading past weeks…
      </p>
    );
  }
  if (!data.length) return <p className="radar-state">No Weekly Edition has been saved yet.</p>;
  return (
    <section className="radar-weeks" aria-labelledby="radar-weeks-heading">
      <h2 id="radar-weeks-heading" className="radar-section-label">
        Past weeks
      </h2>
      <ol className="radar-week-list">
        {data.map(({ week_of, stories }) => (
          <li key={week_of}>
            <a
              href={weeklyEditionHref(week_of)}
              aria-current={week_of === shown ? "page" : undefined}
              onClick={(event) => {
                if (!plainClick(event)) return;
                event.preventDefault();
                onWeek(week_of);
              }}
            >
              <span>{formatWeekOf(week_of)}</span>
              <span className="radar-muted">
                {stories} {stories === 1 ? "story" : "stories"}
              </span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
