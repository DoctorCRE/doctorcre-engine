import { words } from "./knowledge-values.tsx";
import { centralDay, centralTime, platformLabels, type QueuePost } from "./marketing.tsx";
import { calendarDays } from "./marketing-calendar-model.ts";
import { BadgeView, statusBadge, Thumbnail } from "./marketing-review.tsx";

export function Calendar({
  week,
  posts,
  today,
  allPartners,
  selected,
  open,
}: {
  week: string;
  posts: QueuePost[];
  today: string;
  allPartners: boolean;
  selected: string | null;
  open: (id: string) => void;
}) {
  const byId = new Map(posts.map((post) => [post.id, post]));
  return (
    <section className="marketing-calendar" aria-label="Week calendar">
      {calendarDays({ week, posts }).map(({ day, post_ids }) => {
        const label = centralDay(`${day}T12:00:00Z`);
        return (
          <section
            key={day}
            className="marketing-calendar-day marketing-pane"
            aria-label={label}
            aria-current={day === today ? "date" : undefined}
          >
            <h2>{day === today ? `${label} · Today` : label}</h2>
            {post_ids.length === 0 ? (
              <p className="marketing-muted">No posts</p>
            ) : (
              <ul>
                {post_ids.map((id) => {
                  const post = byId.get(id);
                  if (!post) return null;
                  const badge = statusBadge(post);
                  const scheduledTime = centralTime(post.scheduled_at);
                  const platformLabel = platformLabels[post.platform] ?? words(post.platform);
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        className="marketing-card"
                        data-post-card={id}
                        aria-current={id === selected}
                        onClick={() => open(id)}
                      >
                        <Thumbnail post={post} />
                        <span className="marketing-row-title">
                          {badge.label.includes(scheduledTime) ? platformLabel : `${platformLabel} · ${scheduledTime}`}
                        </span>
                        {allPartners && <span className="marketing-muted">{post.owner.name}</span>}
                        <span className="marketing-row-text">{post.text?.body ?? "No text yet."}</span>
                        <BadgeView badge={badge} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}
