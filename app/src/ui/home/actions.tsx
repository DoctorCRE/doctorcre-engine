import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { formatClock } from "../primitives/formatters.ts";
import { formatFullCentralDate } from "./bento.ts";
import { dashboardWeek } from "./dashboard-read.ts";
import { scheduleTitle } from "./today-lines.ts";

// Home keeps its own week label: a module shared with Territory Radar would add a chunk to Home's boot graph.
const weekDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

export function HomeActions({
  today,
  tomorrow = false,
  expanded,
  toggleSchedule,
  updatedAt,
  refreshing,
  refresh,
}: {
  today: string;
  tomorrow?: boolean;
  expanded?: boolean;
  toggleSchedule?: () => void;
  updatedAt?: number;
  refreshing?: boolean;
  refresh?: () => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const radarWeek = dashboardWeek(today);
  const [statusSlot] = useState(() => document.getElementById("appFreshnessSlot"));
  useLayoutEffect(() => {
    const title = document.querySelector("#appTopbar .app-layout-title");
    if (!title) return;
    const host = document.createElement("div");
    host.className = "home-topbar-slot";
    title.after(host);
    setSlot(host);
    return () => host.remove();
  }, []);
  const status =
    statusSlot && refresh && updatedAt
      ? createPortal(
          <>
            <button
              type="button"
              className="app-status-refresh"
              aria-label="Refresh Home"
              disabled={refreshing}
              onClick={refresh}
            >
              <svg className="app-shell-icon app-refresh-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5" />
              </svg>
            </button>
            <time dateTime={new Date(updatedAt).toISOString()}>Updated {formatClock(new Date(updatedAt))}</time>
          </>,
          statusSlot,
        )
      : null;
  return (
    <>
      {status}
      {slot &&
        createPortal(
          <>
            <time dateTime={today}>{formatFullCentralDate(today)}</time>
            <a className="home-radar-link" href={`/territory-radar?week=${radarWeek}`}>
              Territory Radar
              <span className="home-radar-week"> · Week of {weekDay.format(new Date(`${radarWeek}T12:00:00Z`))}</span>
            </a>
            {toggleSchedule && (
              <button
                type="button"
                className="v2-btn v2-btn--quiet home-schedule-toggle"
                aria-expanded={expanded}
                aria-controls="home-schedule"
                onClick={toggleSchedule}
              >
                {scheduleTitle(tomorrow)}
              </button>
            )}
          </>,
          slot,
        )}
    </>
  );
}

/** Covering the other partner's Home sits in the account menu's Workspace group, out of the top bar. */
export function CoverMenuItem({ partner, disabled, cover }: { partner: string; disabled: boolean; cover: () => void }) {
  const [group] = useState(() => document.getElementById("accountWorkspaceControls"));
  if (!group) return null;
  return createPortal(
    <button
      type="button"
      className="v2-menu-item home-cover-entry"
      disabled={disabled}
      onClick={() => {
        document.getElementById("accountMenu")?.setAttribute("hidden", "");
        document.getElementById("selfAvatar")?.setAttribute("aria-expanded", "false");
        cover();
      }}
    >
      {/* Lucide users, matching the account menu's icon column. */}
      <svg className="app-shell-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
      Cover {partner}
    </button>,
    group,
  );
}
