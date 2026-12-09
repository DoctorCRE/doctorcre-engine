import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { formatFullCentralDate } from "./bento.ts";

export function HomeActions({
  today,
  expanded,
  toggleSchedule,
}: {
  today: string;
  expanded?: boolean;
  toggleSchedule?: () => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const title = document.querySelector("#appTopbar .app-layout-title");
    if (!title) return;
    const host = document.createElement("div");
    host.className = "home-topbar-slot";
    title.after(host);
    setSlot(host);
    return () => host.remove();
  }, []);
  return (
    slot &&
    createPortal(
      <>
        <time dateTime={today}>{formatFullCentralDate(today)}</time>
        {toggleSchedule && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet home-schedule-toggle"
            aria-expanded={expanded}
            aria-controls="home-schedule"
            onClick={toggleSchedule}
          >
            Today's Schedule
          </button>
        )}
      </>,
      slot,
    )
  );
}

/** Covering the other partner's Home sits in the account menu's Workspace group, out of the top bar. */
export function CoverMenuItem({ partner, disabled, cover }: { partner: string; disabled: boolean; cover: () => void }) {
  const [group] = useState(() => document.getElementById("accountWorkspaceControls"));
  if (!group) return null;
  return createPortal(
    <button
      type="button"
      className="home-cover-entry"
      disabled={disabled}
      onClick={() => {
        document.getElementById("accountMenu")?.setAttribute("hidden", "");
        document.getElementById("selfAvatar")?.setAttribute("aria-expanded", "false");
        cover();
      }}
    >
      Cover {partner}
    </button>,
    group,
  );
}
