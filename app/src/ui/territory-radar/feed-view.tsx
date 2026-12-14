import { type RefObject, useEffect, useRef, useState } from "react";
import {
  RADAR_CATEGORY_LABELS,
  RADAR_CONFIDENCE_LABELS,
  RADAR_CORRIDORS,
  type RadarConfidence,
} from "../../../../shared/territory-radar-wire.ts";
import { LiveMatches } from "./live-matches.tsx";
import {
  corridorLabel,
  DEFAULT_RADAR_FILTERS,
  filtersActive,
  filtersFromParams,
  formatCentralDate,
  RADAR_FEED_STATES,
  type RadarFeedState,
  type RadarFilters,
  signalFromItem,
} from "./model.ts";
import type { RadarSessionState } from "./session-store.ts";
import { type OpenSignal, SignalBadges } from "./snapshot-view.tsx";

const SEARCH_DELAY_MS = 250;
const STATE_LABELS: Record<RadarFeedState, string> = {
  active: "Active",
  watching: "Watching",
  pinned: "Pinned",
  dismissed: "Dismissed",
};
const CONFIDENCE_CHOICES: (RadarConfidence | null)[] = [null, "official", "reported", "rumor"];

/** One filter value from a control, validated the same way as a value from the address. */
const chosen = <Key extends "corridor" | "category">(key: Key, value: string): RadarFilters[Key] =>
  filtersFromParams(new URLSearchParams({ [key]: value })).filters[key];

/** The rows the feed shows for the current filters, or null while another query's rows are still on screen. */
export function shownItems(feed: RadarSessionState["feed"], state: RadarFeedState) {
  if (!feed.data || feed.dataQuery !== feed.query) return null;
  return state === "active" ? feed.data.items.filter(({ my_state }) => my_state !== "dismissed") : feed.data.items;
}

function SearchField({
  value,
  inputRef,
  onSearch,
}: {
  value: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onSearch: (q: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (value !== draftRef.current.trim()) setDraft(value);
  }, [value]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const change = (next: string) => {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    // eslint-disable-next-line no-restricted-syntax -- One debounce timer per keystroke, cleared on the next keystroke and on unmount.
    timer.current = setTimeout(() => {
      timer.current = null;
      onSearch(next.trim());
    }, SEARCH_DELAY_MS);
  };
  return (
    <input
      ref={inputRef}
      type="search"
      className="v2-field radar-search"
      placeholder="Search a street, corridor or project"
      aria-label="Search signals"
      aria-keyshortcuts="/"
      data-slash-search
      value={draft}
      onChange={(event) => change(event.target.value)}
    />
  );
}

function FilterBand({
  filters,
  onFilters,
  searchRef,
}: {
  filters: RadarFilters;
  onFilters: (filters: RadarFilters) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const set = (patch: Partial<RadarFilters>) => onFilters({ ...filters, ...patch });
  return (
    <fieldset className="radar-band" aria-label="Signal filters">
      <label className="radar-field">
        <span className="radar-label">Corridor</span>
        <select
          className="v2-field"
          value={filters.corridor ?? ""}
          onChange={(event) => set({ corridor: chosen("corridor", event.target.value) })}
        >
          <option value="">All corridors</option>
          {(["core", "extended"] as const).map((group) => (
            <optgroup key={group} label={group === "core" ? "Core Gulf Coast" : "Extended"}>
              {RADAR_CORRIDORS.filter((entry) => entry.group === group).map(({ corridor, label }) => (
                <option key={corridor} value={corridor}>
                  {label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="radar-field">
        <span className="radar-label">Category</span>
        <select
          className="v2-field"
          value={filters.category ?? ""}
          onChange={(event) => set({ category: chosen("category", event.target.value) })}
        >
          <option value="">All categories</option>
          {Object.entries(RADAR_CATEGORY_LABELS).map(([category, label]) => (
            <option key={category} value={category}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="v2-segmented" aria-label="Confidence">
        {CONFIDENCE_CHOICES.map((confidence) => (
          <button
            key={confidence ?? "all"}
            type="button"
            className="v2-segment"
            aria-pressed={filters.confidence === confidence}
            onClick={() => set({ confidence })}
          >
            {confidence ? RADAR_CONFIDENCE_LABELS[confidence] : "All"}
          </button>
        ))}
      </fieldset>
      <fieldset className="v2-segmented" aria-label="My state">
        {RADAR_FEED_STATES.map((state) => (
          <button
            key={state}
            type="button"
            className="v2-segment"
            aria-pressed={filters.state === state}
            onClick={() => set({ state })}
          >
            {STATE_LABELS[state]}
          </button>
        ))}
      </fieldset>
      <SearchField value={filters.q} inputRef={searchRef} onSearch={(q) => set({ q })} />
      {filtersActive(filters) && (
        <button type="button" className="v2-btn v2-btn--ghost" onClick={() => onFilters(DEFAULT_RADAR_FILTERS)}>
          Clear filters
        </button>
      )}
    </fieldset>
  );
}

export function FeedView({
  feed,
  filters,
  selectedId,
  onFilters,
  onOpen,
  onMore,
  onReload,
}: {
  feed: RadarSessionState["feed"];
  filters: RadarFilters;
  selectedId: string | null;
  onFilters: (filters: RadarFilters) => void;
  onOpen: OpenSignal;
  onMore: () => void;
  onReload: () => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);
  const items = shownItems(feed, filters.state);
  const next = items && feed.data?.next_before;
  return (
    <>
      <FilterBand filters={filters} onFilters={onFilters} searchRef={searchRef} />
      <div className="radar-scroll">
        {feed.read === "unavailable" && !feed.refused && (
          <div className="radar-banner" data-status="danger" role="alert">
            <span className="v2-status-glyph" aria-hidden="true" />
            <span>{items ? "Signals may be out of date." : "Signals unavailable."}</span>
            <button type="button" className="v2-btn v2-btn--secondary" onClick={onReload}>
              Try again
            </button>
          </div>
        )}
        {!items && feed.read === "reading" && (
          <p className="radar-state" aria-busy="true">
            Loading signals…
          </p>
        )}
        {items?.length === 0 && (
          <div className="radar-state">
            <p>{filtersActive(filters) ? "No signals match these filters." : "No signals yet."}</p>
            {filtersActive(filters) && (
              <button
                type="button"
                className="v2-btn v2-btn--secondary"
                onClick={() => onFilters(DEFAULT_RADAR_FILTERS)}
              >
                Clear filters
              </button>
            )}
          </div>
        )}
        {items && items.length > 0 && (
          <ul className="radar-rows" aria-label="Signals, newest first">
            {items.map((item) => {
              const signal = signalFromItem(item);
              const place = [item.location_text, item.jurisdiction].filter(Boolean).join(", ");
              const detected = formatCentralDate(item.detected_at);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={item.id === selectedId ? "v2-row radar-row is-selected" : "v2-row radar-row"}
                    data-signal-id={item.id}
                    data-rumor={item.confidence === "rumor" ? "" : undefined}
                    aria-current={item.id === selectedId ? "true" : undefined}
                    onClick={() => onOpen(item.id)}
                  >
                    <span className="v2-row-title">{item.title}</span>
                    <span className="v2-row-meta">
                      {[
                        corridorLabel(item.corridor),
                        RADAR_CATEGORY_LABELS[item.category],
                        place,
                        item.source_name,
                        detected && `Detected ${detected}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <SignalBadges signal={signal} />
                  </button>
                  {item.live_matches && (
                    <details>
                      <summary className="v2-row v2-row-title">
                        {item.live_matches.targets.length === 1
                          ? "1 possible match"
                          : `${item.live_matches.targets.length} possible matches`}
                      </summary>
                      <LiveMatches matches={item.live_matches} />
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {next && (
          <div className="radar-more-row">
            {feed.more === "failed" && <span>Couldn't load more signals.</span>}
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              aria-busy={feed.more === "loading" ? "true" : undefined}
              onClick={onMore}
            >
              Load more signals
            </button>
          </div>
        )}
      </div>
    </>
  );
}
