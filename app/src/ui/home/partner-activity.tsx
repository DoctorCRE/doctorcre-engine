import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { PartnerActivityFeed, PartnerActivityItem } from "../../../../shared/partner-activity.ts";
import { centralToday } from "../central-time.ts";
import { formatClock, formatDay } from "../primitives/formatters.ts";

type PartnerActivityRequest = (path: string, init?: RequestInit) => Promise<Response>;

const path = "/api/engine/home/partner-activity";
const queryKey = ["home-partner-activity"] as const;
const DEFAULT_VISIBLE = 3;

async function sessionRequest(url: string, init: RequestInit = {}): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  const deadline = AbortSignal.timeout(10_000);
  return sessionFetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
}

function previousCentralDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function formatActivityTime(iso: string, now: Date = new Date()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffMs = now.getTime() - ms;
  const date = new Date(ms);
  if (diffMs >= -60_000 && diffMs < 60_000) return "Just now";
  if (diffMs >= 60_000 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  const today = centralToday(now);
  const itemDay = centralToday(date);
  if (diffMs >= 3_600_000 && diffMs < 24 * 3_600_000 && itemDay === today)
    return `${Math.floor(diffMs / 3_600_000)}h ago`;
  const clock = formatClock(date);
  if (itemDay === previousCentralDay(today)) return `Yesterday · ${clock}`;
  return `${formatDay(date)} · ${clock}`;
}

function ActivityRow({ item, now }: { item: PartnerActivityItem; now: Date }) {
  return (
    <li className="home-partner-activity-row">
      <div className="home-partner-activity-line">
        <strong className="home-partner-activity-actor">{item.partner_name}</strong>{" "}
        <span className="home-partner-activity-summary">{item.summary}</span>
      </div>
      <div className="home-partner-activity-meta">
        <a className="home-partner-activity-deal" href={`/deals?deal=${encodeURIComponent(item.deal_id)}`}>
          {item.deal_name}
        </a>
        {" · "}
        <time dateTime={item.occurred_at} style={{ whiteSpace: "nowrap" }}>
          {formatActivityTime(item.occurred_at, now)}
        </time>
      </div>
    </li>
  );
}

/** Compact strip summarizing the other partner's recent deal updates; hidden when empty. */
export function PartnerActivity({
  show,
  request = sessionRequest,
  now = () => new Date(),
}: {
  show: boolean;
  request?: PartnerActivityRequest;
  now?: () => Date;
}) {
  const [expanded, setExpanded] = useState(false);
  const feed = useQuery({
    queryKey,
    enabled: show,
    queryFn: async ({ signal }): Promise<PartnerActivityFeed> => {
      const response = await request(path, { signal });
      const result: PartnerActivityFeed | null = response.ok ? await response.json() : null;
      if (!Array.isArray(result?.items) || typeof result.total !== "number")
        throw Error("Partner activity unavailable.");
      return result;
    },
  });

  const items = feed.data?.items ?? [];
  if (!show || !items.length) return null;

  const currentNow = now();
  const hiddenCount = Math.max(0, items.length - DEFAULT_VISIBLE);
  const visible = expanded ? items : items.slice(0, DEFAULT_VISIBLE);

  return (
    <section className="home-partner-activity" aria-label="Since you were last here">
      <header className="home-partner-activity-header">
        <strong>Since you were last here</strong>
      </header>
      <ul className="home-partner-activity-list">
        {visible.map((item) => (
          <ActivityRow key={item.id} item={item} now={currentNow} />
        ))}
      </ul>
      {hiddenCount > 0 && (
        <button
          type="button"
          className="v2-btn v2-btn--quiet home-partner-activity-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show fewer" : `Show ${hiddenCount} more`}
        </button>
      )}
    </section>
  );
}
