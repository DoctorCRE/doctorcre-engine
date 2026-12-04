import { useEffect, useRef, useState } from "react";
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
import type { QueueView } from "./marketing-calendar-model.ts";
import { BadgeView, type Draft, Review, statusBadge } from "./marketing-review.tsx";

const filters = [
  { id: "all", label: "All" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
] as const;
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
  reload,
  week,
  mode,
  setMode,
  platform,
  setPlatform,
  needsApproval,
  setNeedsApproval,
  postId,
  setPostId,
}: {
  read: Read<MarketingQueue>;
  api: Api;
  allPartners: boolean;
  reload: () => void;
  week: string;
  mode: Mode;
  setMode: (mode: Mode) => void;
  platform: Platform;
  setPlatform: (platform: Platform) => void;
  needsApproval: boolean;
  setNeedsApproval: (needsApproval: boolean) => void;
  postId: string | null;
  setPostId: (id: string | null) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState("");
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (postId || !returnTo.current) return;
    document.querySelector<HTMLElement>(`[data-post-card="${CSS.escape(returnTo.current)}"]`)?.focus();
    returnTo.current = null;
  }, [postId]);

  const toolbar = (
    <div className="marketing-toolbar">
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
        <button
          type="button"
          className="marketing-filter"
          aria-pressed={needsApproval}
          onClick={() => setNeedsApproval(!needsApproval)}
        >
          Needs approval
        </button>
      </div>
    </div>
  );
  if (read.state === "loading")
    return (
      <>
        {toolbar}
        <p role="status">Reading the queue…</p>
      </>
    );
  if (read.state === "failed")
    return (
      <>
        {toolbar}
        <p role="status">
          The marketing queue is unavailable.{" "}
          <button className="btn" type="button" onClick={reload}>
            Try again
          </button>
        </p>
      </>
    );

  const now = Date.now();
  const posts = read.data.posts.filter(
    (post) => (platform === "all" || post.platform === platform) && (!needsApproval || post.status === "drafted"),
  );
  const review = (post: QueuePost, onClose?: () => void) => (
    <Review
      key={post.id}
      post={post}
      allPartners={allPartners}
      api={api}
      draft={draft}
      setDraft={setDraft}
      notice={notice}
      setNotice={setNotice}
      now={now}
      {...(onClose ? { onClose } : {})}
    />
  );
  const open = (id: string) => {
    setPostId(id);
    setNotice("");
  };

  if (mode === "calendar") {
    const current = read.data.posts.find((post) => post.id === postId);
    return (
      <>
        {toolbar}
        <div className={current ? "marketing-board is-open" : "marketing-board"}>
          <Calendar
            week={week}
            posts={posts}
            today={api.today}
            allPartners={allPartners}
            selected={postId}
            open={open}
            now={now}
          />
          {current && (
            <aside className="marketing-workspace" aria-label="Review workspace">
              {review(current, () => {
                returnTo.current = current.id;
                setPostId(null);
              })}
            </aside>
          )}
        </div>
      </>
    );
  }

  const days = new Map<string, QueuePost[]>();
  for (const post of posts)
    days.set(centralDay(post.scheduled_at), [...(days.get(centralDay(post.scheduled_at)) ?? []), post]);
  const current = posts.find((post) => post.id === postId) ?? posts[0];
  return (
    <>
      {toolbar}
      {posts.length === 0 ? (
        <p>No posts this week.</p>
      ) : (
        <div className="marketing-split">
          <nav className="marketing-list" aria-label="Posts">
            {[...days].map(([day, rows]) => (
              <section key={day} aria-label={day}>
                <h3 className="marketing-day">{day}</h3>
                <ul>
                  {rows.map((post) => (
                    <li key={post.id}>
                      <button
                        type="button"
                        data-post-card={post.id}
                        aria-current={post.id === current?.id}
                        onClick={() => open(post.id)}
                      >
                        <span className="marketing-row-title">
                          {platformLabels[post.platform] ?? words(post.platform)} · {centralTime(post.scheduled_at)}
                        </span>
                        {allPartners && <span className="marketing-muted">{post.owner.name}</span>}
                        <span className="marketing-row-text">{post.text?.body ?? "No text yet."}</span>
                        <BadgeView badge={statusBadge(post, now)} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </nav>
          {current && review(current)}
        </div>
      )}
    </>
  );
}
