import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { words } from "./knowledge-values.tsx";
import type { Api, MarketingQueue, Read } from "./marketing.tsx";
import { platformLabels } from "./marketing-ads-model.ts";
import { Calendar } from "./marketing-calendar.tsx";
import {
  byScheduledTime,
  firstWaiting,
  postFocus,
  type QueueFocus,
  type QueueView,
  queueShortcut,
} from "./marketing-calendar-model.ts";
import { centralDay, centralTime, useMedia } from "./marketing-display.tsx";
import { WeeklyContentPlan } from "./marketing-queue-plan.tsx";
import {
  announce,
  BadgeView,
  captionOf,
  type Draft,
  type Outcome,
  Review,
  statusBadge,
  statusReason,
  Thumbnail,
} from "./marketing-review.tsx";

export const platforms = [
  { id: "all", label: "All channels" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "x", label: "X" },
] as const;
export const focuses: { id: QueueFocus; label: string }[] = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs approval" },
  { id: "approved", label: "Approved" },
  { id: "published", label: "Published" },
];
export type Platform = (typeof platforms)[number]["id"];

function Sheet({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="v2-sheet marketing-sheet"
      aria-label="Review workspace"
      onCancel={(event) => {
        // The pane's own Escape handling closes it, so a busy save is never cut off.
        event.preventDefault();
      }}
    >
      {children}
    </dialog>
  );
}

export function Queue({
  read,
  api,
  allPartners,
  mine,
  reload,
  week,
  mode,
  platform,
  focus,
  postId,
  setPostId,
  summary,
}: {
  read: Read<MarketingQueue>;
  api: Api;
  allPartners: boolean;
  mine: boolean;
  reload: () => void;
  week: string;
  mode: QueueView["mode"];
  platform: Platform;
  focus: QueueFocus;
  postId: string | null;
  setPostId: (id: string | null) => void;
  summary: ReactNode;
}) {
  // A computer docks the pane beside the week; anything narrower reviews in a bottom sheet.
  const docked = useMedia("(min-width: 1024px)");
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [notice, setNotice] = useState("");
  const [focusOnOpen, setFocusOnOpen] = useState(true);
  const returnTo = useRef<string | null>(null);
  const arrived = useRef(new Set<string>());
  const selected = useRef(postId);
  selected.current = postId;
  const queuePosts = read.state === "ready" ? read.data.posts : [];
  const platformPosts = queuePosts
    .filter((post) => platform === "all" || post.platform === platform)
    .sort(byScheduledTime);
  const posts = platformPosts.filter((post) => focus === "all" || postFocus(post) === focus);
  const open = (id: string) => {
    setFocusOnOpen(true);
    setPostId(id);
    setNotice("");
  };

  // Review comes first: on a computer, Mine opens each week on the first post waiting for its owner.
  const arrival = `${week}:${mine}`;
  useEffect(() => {
    if (read.state !== "ready" || arrived.current.has(arrival)) return;
    arrived.current.add(arrival);
    if (postId || !mine || !docked) return;
    const waiting = firstWaiting(platformPosts);
    if (!waiting) return;
    setFocusOnOpen(false);
    setPostId(waiting.id);
  });

  const navigate = useEffectEvent((event: KeyboardEvent) => {
    const key = queueShortcut(event);
    if (key !== "j" && key !== "k") return;
    const index = posts.findIndex(({ id }) => id === postId);
    const next = key === "j" ? posts[index + 1] : posts[index < 0 ? posts.length - 1 : index - 1];
    if (!next) return;
    event.preventDefault();
    open(next.id);
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => navigate(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // The selected tile stays in view beside the pane, including when a linked post opens before its tile is drawn.
  const drawn = read.state === "ready";
  useEffect(() => {
    if (postId && drawn)
      document
        .querySelector(`[data-post-card="${CSS.escape(postId)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [postId, drawn]);
  useEffect(() => {
    if (postId || !returnTo.current) return;
    document.querySelector<HTMLElement>(`[data-post-card="${CSS.escape(returnTo.current)}"]`)?.focus();
    returnTo.current = null;
  }, [postId]);

  if (read.state === "loading")
    return (
      <p className="marketing-state" role="status">
        Reading the queue…
      </p>
    );
  if (read.state === "failed")
    return (
      <p className="marketing-state" role="status">
        The marketing queue is unavailable.{" "}
        <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );

  // The address picks the post from the whole view, so a filter never swaps in a different post.
  const current = read.data.posts.find((post) => post.id === postId);
  const close = (id: string) => {
    returnTo.current = id;
    setNotice("");
    setPostId(null);
  };
  const advance = (from: string, latest: MarketingQueue, outcome: Outcome) => {
    if (selected.current !== from) return;
    const eligible = new Set(platformPosts.map(({ id }) => id));
    const after = latest.posts.find(({ id }) => id === from);
    const pending = latest.posts.filter((post) => eligible.has(post.id) && post.id !== from);
    const next =
      (after && firstWaiting(pending.filter((post) => byScheduledTime(post, after) > 0))) ?? firstWaiting(pending);
    setNotice("");
    setFocusOnOpen(true);
    setPostId(next?.id ?? null);
    announce(outcome, () => setPostId(from));
  };
  const review = current && (
    <Review
      key={current.id}
      post={current}
      allPartners={allPartners}
      mine={mine}
      api={api}
      draft={drafts.get(current.id) ?? null}
      setDraft={(draft) =>
        setDrafts((prior) => {
          const next = new Map(prior);
          if (draft) next.set(current.id, draft);
          else next.delete(current.id);
          return next;
        })
      }
      notice={notice}
      setNotice={(message) => {
        if (selected.current === current.id) setNotice(message);
      }}
      posts={queuePosts}
      focusOnOpen={focusOnOpen}
      onAdvance={(latest, outcome) => advance(current.id, latest, outcome)}
      onClose={() => close(current.id)}
    />
  );
  const days = new Map<string, typeof posts>();
  for (const post of posts)
    days.set(centralDay(post.scheduled_at), [...(days.get(centralDay(post.scheduled_at)) ?? []), post]);

  return (
    <div className="marketing-queue">
      <div className="marketing-week-scroll">
        {mode === "calendar" ? (
          <Calendar
            week={week}
            posts={posts}
            today={api.today}
            allPartners={allPartners}
            selected={postId}
            open={open}
          />
        ) : posts.length === 0 ? (
          <p className="marketing-state">No posts this week.</p>
        ) : (
          <nav className="marketing-list" aria-label="Posts">
            {[...days].map(([day, rows]) => (
              <section key={day} aria-label={day}>
                <h2 className="marketing-day">{day}</h2>
                <ul>
                  {rows.map((post) => {
                    const reason = statusReason(post);
                    return (
                      <li key={post.id}>
                        <button
                          type="button"
                          className={post.id === postId ? "v2-row marketing-row is-selected" : "v2-row marketing-row"}
                          data-post-card={post.id}
                          aria-current={post.id === postId}
                          onClick={() => open(post.id)}
                        >
                          <span className="v2-row-meta">
                            <BadgeView badge={statusBadge(post)} />
                          </span>
                          <span className="v2-row-title">
                            {platformLabels[post.platform] ?? words(post.platform)} · {centralTime(post.scheduled_at)}
                            {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
                          </span>
                          <span className="marketing-row-text">{captionOf(post)}</span>
                          {reason && <span className="v2-row-meta">{reason}</span>}
                          <Thumbnail post={post} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </nav>
        )}
        {mine && <WeeklyContentPlan week={week} save={api.save} onQueued={reload} />}
      </div>
      {docked ? (
        review ? (
          <aside className="marketing-dock" aria-label="Review workspace">
            {review}
          </aside>
        ) : (
          <aside className="marketing-dock" aria-label="Week summary">
            {summary}
          </aside>
        )
      ) : (
        <>
          {review && <Sheet>{review}</Sheet>}
          <section className="marketing-phone-summary" aria-label="Week summary">
            {summary}
          </section>
        </>
      )}
    </div>
  );
}
