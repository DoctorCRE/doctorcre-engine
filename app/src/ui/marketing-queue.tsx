import { useEffect, useEffectEvent, useRef, useState } from "react";
import { words } from "./knowledge-values.tsx";
import {
  type Api,
  centralDay,
  centralTime,
  type MarketingQueue,
  platformLabels,
  type QueuePost,
  type Read,
} from "./marketing.tsx";
import { Calendar } from "./marketing-calendar.tsx";
import {
  byScheduledTime,
  postFocus,
  type QueueFocus,
  type QueueView,
  queueShortcut,
} from "./marketing-calendar-model.ts";
import { BadgeView, type Draft, Review, statusBadge, Thumbnail } from "./marketing-review.tsx";

const filters = [
  { id: "all", label: "All" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "x", label: "X" },
] as const;
const focusFilters: { id: QueueFocus; label: string }[] = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs review" },
  { id: "held", label: "Revisions & Paused" },
  { id: "approved", label: "Approved" },
];
export type Platform = (typeof filters)[number]["id"];
type Mode = QueueView["mode"];
const modes: { id: Mode; label: string }[] = [
  { id: "calendar", label: "Calendar" },
  { id: "list", label: "List" },
];

export function Queue({
  read,
  api,
  allPartners,
  mine,
  reload,
  week,
  mode,
  setMode,
  platform,
  setPlatform,
  focus,
  setFocus,
  postId,
  setPostId,
}: {
  read: Read<MarketingQueue>;
  api: Api;
  allPartners: boolean;
  mine: boolean;
  reload: () => void;
  week: string;
  mode: Mode;
  setMode: (mode: Mode) => void;
  platform: Platform;
  setPlatform: (platform: Platform) => void;
  focus: QueueFocus;
  setFocus: (focus: QueueFocus) => void;
  postId: string | null;
  setPostId: (id: string | null) => void;
}) {
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [notice, setNotice] = useState("");
  const returnTo = useRef<string | null>(null);
  const selected = useRef(postId);
  selected.current = postId;
  const queuePosts = read.state === "ready" ? read.data.posts : [];
  const platformPosts = queuePosts
    .filter((post) => platform === "all" || post.platform === platform)
    .sort(byScheduledTime);
  const posts = platformPosts.filter((post) => focus === "all" || postFocus(post) === focus);
  const open = (id: string) => {
    setPostId(id);
    setNotice("");
  };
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
  // An open post narrows the calendar, so its card slides back into view beside the workspace, including when a
  // linked post opens before the queue has drawn its card.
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

  const toolbar = (
    <div className="marketing-toolbar marketing-queue-tools">
      <div className="marketing-filters" role="toolbar" aria-label="Queue view">
        {modes.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="marketing-filter"
            aria-pressed={mode === id}
            onClick={() => setMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="marketing-filters" role="toolbar" aria-label="Queue filters">
        {filters.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="marketing-filter"
            aria-pressed={platform === id}
            onClick={() => setPlatform(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="marketing-filters marketing-focus-filters" role="toolbar" aria-label="Queue focus">
        {focusFilters.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="marketing-filter"
            aria-pressed={focus === id}
            onClick={() => setFocus(id)}
          >
            {label}
            {id !== "all" && ` (${platformPosts.filter((post) => postFocus(post) === id).length})`}
          </button>
        ))}
      </div>
    </div>
  );
  if (read.state === "loading")
    return (
      <>
        {toolbar}
        <p className="marketing-state" role="status">
          Reading the queue…
        </p>
      </>
    );
  if (read.state === "failed")
    return (
      <>
        {toolbar}
        <p className="marketing-state" role="status">
          The marketing queue is unavailable.{" "}
          <button className="btn" type="button" onClick={reload}>
            Try again
          </button>
        </p>
      </>
    );

  // The address picks the post from the whole view, so a filter never swaps in a different post.
  const current = read.data.posts.find((post) => post.id === postId);
  const workspace = current && (
    <aside className="marketing-workspace marketing-pane" aria-label="Review workspace">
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
        onAdvance={(latest, message) => {
          if (selected.current !== current.id) return;
          const eligible = new Set(platformPosts.map(({ id }) => id));
          const pending = latest.posts
            .filter(
              (post) =>
                eligible.has(post.id) && post.id !== current.id && post.can_review && postFocus(post) === "review",
            )
            .sort(byScheduledTime);
          const next = pending.find((post) => byScheduledTime(post, current) > 0) ?? pending[0];
          if (next) {
            setPostId(next.id);
            setNotice(`${message} Next post needs review.`);
          } else {
            setNotice(message);
          }
        }}
        onClose={() => {
          returnTo.current = current.id;
          setNotice("");
          setPostId(null);
        }}
      />
    </aside>
  );
  const days = new Map<string, QueuePost[]>();
  for (const post of posts)
    days.set(centralDay(post.scheduled_at), [...(days.get(centralDay(post.scheduled_at)) ?? []), post]);

  return (
    <>
      {toolbar}
      {notice && !current && (
        <p className="marketing-feedback" role="status">
          {notice}
        </p>
      )}
      <div className={current ? "marketing-board is-open" : "marketing-board"}>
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
          <nav className="marketing-list marketing-pane" aria-label="Posts">
            {[...days].map(([day, rows]) => (
              <section key={day} aria-label={day}>
                <h2 className="marketing-day">{day}</h2>
                <ul>
                  {rows.map((post) => (
                    <li key={post.id}>
                      <button
                        type="button"
                        data-post-card={post.id}
                        aria-current={post.id === postId}
                        onClick={() => open(post.id)}
                      >
                        <Thumbnail post={post} />
                        <span className="marketing-row-title">
                          {platformLabels[post.platform] ?? words(post.platform)} · {centralTime(post.scheduled_at)}
                        </span>
                        {allPartners && <span className="marketing-muted">{post.owner.name}</span>}
                        <span className="marketing-row-text">{post.text?.body ?? "No text yet."}</span>
                        <BadgeView badge={statusBadge(post)} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </nav>
        )}
        {workspace}
      </div>
    </>
  );
}
