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
  mine,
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
  mine: boolean;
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

  const now = Date.now();
  const posts = read.data.posts.filter(
    (post) => (platform === "all" || post.platform === platform) && (!needsApproval || post.status === "drafted"),
  );
  const open = (id: string) => {
    setPostId(id);
    setNotice("");
  };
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
        draft={draft}
        setDraft={setDraft}
        notice={notice}
        setNotice={setNotice}
        now={now}
        onClose={() => {
          returnTo.current = current.id;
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
      <div className={current ? "marketing-board is-open" : "marketing-board"}>
        {mode === "calendar" ? (
          <Calendar
            week={week}
            posts={posts}
            today={api.today}
            allPartners={allPartners}
            selected={postId}
            open={open}
            now={now}
          />
        ) : posts.length === 0 ? (
          <p className="marketing-state">No posts this week.</p>
        ) : (
          <nav className="marketing-list marketing-pane" aria-label="Posts">
            {[...days].map(([day, rows]) => (
              <section key={day} aria-label={day}>
                <h3 className="marketing-day">{day}</h3>
                <ul>
                  {rows.map((post) => (
                    <li key={post.id}>
                      <button
                        type="button"
                        data-post-card={post.id}
                        aria-current={post.id === postId}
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
        )}
        {workspace}
      </div>
    </>
  );
}
