import type { QueryClient } from "@tanstack/react-query";
import { createLeadClient } from "../lead-management/client.ts";
import { readComingUp } from "./coming-up-tile.tsx";
import { readyOutreachDrafts } from "./daily-outreach-card.tsx";
import {
  type DailyCallTarget,
  dashboardWeek,
  queueCount,
  rankedDeskRows,
  readDailyCallList,
  readDashboard,
} from "./dashboard-read.ts";
import { comingUp } from "./deal-tiles.ts";
import { askedByDocWork, readHomeRanking, readRankedDesk } from "./doc-work-client.ts";
import { snapshotNotes, snapshotPreps, snapshotQuiet, snapshotWarmReplies } from "./home-inbox-helpers.ts";
import type { RankedDesk } from "./home-snapshot.ts";
import { currentInboxItems, type DashboardSnapshot } from "./inbox.tsx";
import { type MeetingRead, meetingOutcomes, readMeetings } from "./meetings.tsx";
import { decisionQueue, queueMoves, subtractHomeNotes } from "./move-queue.ts";
import { dashboardCards, day } from "./sections.tsx";

type HomeReads = {
  dashboard: DashboardSnapshot;
  desk: RankedDesk | undefined;
  meetings: MeetingRead | undefined;
  dates: Awaited<ReturnType<typeof readComingUp>>;
  outreachDrafts: number;
  callList: readonly DailyCallTarget[];
};

/** Home's All count from its reads alone, for a screen that shows the badge without drawing Home. */
export function homeCountOf(reads: HomeReads, actor: string | null | undefined, now: Date) {
  const { dashboard, desk, meetings, dates, outreachDrafts, callList } = reads;
  const today = day(now);
  const cleared = snapshotNotes(dashboard)?.cleared;
  const older = desk?.older.map(({ id }) => id) ?? [];
  const items = currentInboxItems(dashboard.items, new Set([...older, ...askedByDocWork(desk)]));
  const { tiles, decisions } = decisionQueue(dashboardCards(items, today), dashboard.deal_decisions);
  const moves = queueMoves(
    subtractHomeNotes(tiles, cleared),
    comingUp(dates, today, actor),
    meetingOutcomes(meetings, today, new Set()).filter(({ start }) => Date.parse(start) <= now.getTime()),
    snapshotQuiet(dashboard),
    today,
    "partner",
    snapshotPreps(dashboard),
    snapshotWarmReplies(dashboard),
    decisions,
    dashboardWeek(today),
    cleared,
  );
  return queueCount(rankedDeskRows(moves, desk?.ready ?? [], desk?.ranked ?? []), "all", outreachDrafts, callList);
}

export const rankingKey = (actor: string | null | undefined) => ["inbox-ranking", actor] as const;

/** A read that fails counts nothing, as on Home; without the dashboard there is no count. */
export async function readHomeCount(
  cache: QueryClient,
  actor: string | null | undefined,
  readOnly: boolean,
  signal: AbortSignal,
) {
  // Inbox reads the same ranking for its older suggestions, so the two share one request.
  const ranking = cache.fetchQuery({
    queryKey: rankingKey(actor),
    queryFn: (context) => readHomeRanking(context.signal),
    staleTime: 0,
  });
  const optional = <T, Empty>(read: Promise<T>, empty: Empty) => read.catch(() => empty);
  const [dashboard, desk, meetings, dates, outreachDrafts, callList] = await Promise.all([
    readDashboard(signal, readOnly),
    readRankedDesk(signal, undefined, ranking),
    optional(readMeetings(signal), undefined),
    optional(readComingUp(signal), []),
    optional(
      createLeadClient()
        .dailyOutreach(signal)
        .then((batch) => readyOutreachDrafts(batch).length),
      0,
    ),
    optional(readDailyCallList(signal), []),
  ]);
  return homeCountOf({ dashboard, desk, meetings, dates, outreachDrafts, callList }, actor, new Date());
}
