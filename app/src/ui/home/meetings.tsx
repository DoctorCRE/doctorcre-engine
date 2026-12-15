import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { HomeTodayMeetings } from "../../../../shared/calendar.ts";
import type { DealBoard } from "../../../../shared/deals.ts";
import { reportAppFailure } from "../failure-report.ts";
import { object } from "./inbox.tsx";
import { agendaOf, onDay } from "./today-lines.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);
const instant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
type MeetingSection = HomeTodayMeetings["meetings"];
type Event = Record<string, unknown> & Pick<MeetingSection["items"][number], "title" | "start" | "end">;
type OutcomeReview = Event & Pick<MeetingSection["follow_up_reviews"][number], "key">;
type PickerDeal = Pick<DealBoard["deals"][number], "id" | "name" | "owner">;
const availableStates: readonly string[] = ["ready", "empty", "partial"] satisfies Exclude<
  MeetingSection["state"],
  "unavailable"
>[];
function event(value: unknown): Event & { key: string | null } {
  if (
    !object(value) ||
    !text(value.title) ||
    !instant(value.start) ||
    !instant(value.end) ||
    Date.parse(value.end) < Date.parse(value.start)
  )
    throw Error("Meetings unavailable");
  const key = typeof value.key === "string" && /^[a-f0-9]{16}$/.test(value.key) ? value.key : null;
  return { ...value, key, title: value.title, start: value.start, end: value.end };
}

export async function readMeetings(signal: AbortSignal) {
  const { sessionFetch } = await sibling("./private-session.js");
  const response: Response = await sessionFetch("/api/engine/home/today", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Meetings unavailable");
  const answer: unknown = await response.json();
  if (
    !object(answer) ||
    answer.schema_version !== ("home-today.v1" satisfies HomeTodayMeetings["schema_version"]) ||
    answer.ok !== true ||
    !object(answer.meetings) ||
    typeof answer.today !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(answer.today)
  )
    throw Error("Meetings unavailable");
  const calendar = answer.meetings;
  if (!availableStates.includes(String(calendar.state)) || !Array.isArray(calendar.items))
    throw Error("Meetings unavailable");
  const items = calendar.items.map(event);

  const { meetingReviews } = await sibling("./home-meeting-reviews.js");
  const actor = text(answer.viewer) ? answer.viewer : null;
  const pending: OutcomeReview[] = actor ? meetingReviews(calendar) : [];
  const reviews = [...new Map(pending.map((review) => [review.key, review])).values()];
  let deals: PickerDeal[] | null = [];
  if (reviews.length) {
    const [{ createClient }, { scopedDeals }] = await Promise.all([
      sibling("./client.js"),
      sibling("./deal-review-model.js"),
    ]);
    deals = await createClient("live", { docContext: false })
      .then(
        async (client: { getBoard(options: { workspace: "all"; signal: AbortSignal }): Promise<unknown> }) =>
          scopedDeals(await client.getBoard({ workspace: "all", signal }), "team")?.map(
            ({ id, name, owner }: PickerDeal) => ({ id, name, owner }),
          ) ?? null,
      )
      .catch((error: unknown) => {
        if (!signal.aborted) reportAppFailure("Could not read deals for Home meeting review.", error);
        return null;
      });
  }
  const agenda = agendaOf({ today: answer.today, agenda_day: calendar.agenda_day, agenda_date: calendar.agenda_date });
  // Partial can also be the normal confirmation notice accompanying an outcome review.
  const incomplete = calendar.meetings_may_be_missing === true || (calendar.state === "partial" && !reviews.length);
  return { actor, items, reviews, deals, agenda, incomplete };
}
export type MeetingRead = Awaited<ReturnType<typeof readMeetings>>;

export async function dismissMeetingReview(actor: string, key: string): Promise<string> {
  const reviews = await sibling("./home-meeting-reviews.js");
  const result: { notice: string } = await reviews.dismissMeetingReview(actor, key);
  return result.notice;
}

export function MeetingReview({
  review,
  data,
  finish,
  saving,
  disabled,
}: {
  review: MeetingRead["reviews"][number];
  data: MeetingRead | undefined;
  finish: (key: string, message: string) => void;
  saving: (busy: boolean) => void;
  disabled: boolean;
}) {
  const onSaving = useEffectEvent(saving);
  const { key, title, start, end } = review;
  const { actor, deals } = data ?? {};
  // Updating the controller rebuilds its controls, even when the review displays the same data.
  const nextView = useMemo(
    () => ({ actor, deals, calendar: { follow_up_reviews: [{ key, title, start, end, state: "needs_review" }] } }),
    [actor, deals, key, title, start, end],
  );
  const host = useRef<HTMLDivElement>(null);
  const view = useRef(nextView);
  const controller = useRef<{ update: (view: unknown) => void; dispose: () => void }>(null);
  useEffect(() => {
    let live = true;
    void sibling("./home-meeting-reviews.js").then(({ mountHomeMeetingReviews }) => {
      if (!live || !host.current) return;
      controller.current = mountHomeMeetingReviews({
        document,
        host: host.current,
        engine: true,
        onSaving,
        onAnswer: (message: string) => finish(key, message),
      });
      controller.current?.update(view.current);
    });
    return () => {
      live = false;
      controller.current?.dispose();
    };
  }, [finish, key]);
  useEffect(() => {
    view.current = nextView;
    controller.current?.update(nextView);
  }, [nextView]);
  return <div ref={host} inert={disabled} />;
}

type Review = MeetingRead["reviews"][number];

/** Unanswered outcome reviews, each timed by today's same-key meeting when Outlook moved it. */
function meetingOutcomes(data: MeetingRead | undefined, today: string, handled: ReadonlySet<string>): Review[] {
  return (data?.reviews ?? []).flatMap((review) => {
    if (handled.has(review.key)) return [];
    const moved = data?.items.filter((item) => item.key === review.key && onDay(item, today)).at(-1);
    // The outcome logs the time Today's meetings shows.
    return [moved ? { ...review, start: moved.start, end: moved.end } : review];
  });
}

/** The outcome reviews the Inbox shows: every meeting that has started, today's included, until answered. */
export function useMeetingOutcomes(data: MeetingRead | undefined, today: string, handled: ReadonlySet<string>) {
  const [, setClock] = useState(0);
  const now = Date.now();
  const outcomes = meetingOutcomes(data, today, handled);
  const nextStart = Math.min(...outcomes.map(({ start }) => Date.parse(start)).filter((start) => start > now));
  useEffect(() => {
    if (!Number.isFinite(nextStart)) return;
    // eslint-disable-next-line no-restricted-syntax -- One timer for the next meeting to start, cleared when the reviews change.
    const timer = window.setTimeout(() => setClock((tick) => tick + 1), Math.max(0, nextStart - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextStart]);
  return outcomes.filter(({ start }) => Date.parse(start) <= now);
}
