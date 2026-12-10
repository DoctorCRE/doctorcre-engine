import { words } from "./knowledge-values.tsx";
import { centralDay, centralTime, platformLabels, type QueuePost } from "./marketing.tsx";
import { calendarDays } from "./marketing-calendar-model.ts";
import { BadgeView, captionOf, isImage, statusBadge, Thumbnail } from "./marketing-review.tsx";

const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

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
    <section className="marketing-week" aria-label="Week calendar">
      {calendarDays({ week, posts }).map(({ day, post_ids }) => {
        const noon = new Date(`${day}T12:00:00Z`);
        return (
          <section
            key={day}
            className="marketing-day-column"
            aria-label={centralDay(noon.toISOString())}
            aria-current={day === today ? "date" : undefined}
          >
            <h2 className="marketing-day-heading">
              <span>{weekday.format(noon)}</span>
              <span className="marketing-date">{noon.getUTCDate()}</span>
            </h2>
            {post_ids.length === 0 ? (
              <p className="marketing-empty">No posts</p>
            ) : (
              <ul>
                {post_ids.map((id) => {
                  const post = byId.get(id);
                  if (!post) return null;
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        className={id === selected ? "v2-card marketing-tile is-selected" : "v2-card marketing-tile"}
                        data-post-card={id}
                        aria-current={id === selected}
                        onClick={() => open(id)}
                        // Focus alone leaves a half-hidden tile clipped by the week's frame.
                        onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
                      >
                        <Thumbnail post={post} />
                        <span className="v2-card-title marketing-tile-title">
                          <span>{platformLabels[post.platform] ?? words(post.platform)}</span>{" "}
                          <span className="marketing-time">{centralTime(post.scheduled_at)}</span>
                        </span>
                        {!post.media.some(isImage) && (
                          <span className="marketing-tile-words" aria-hidden="true">
                            {captionOf(post)}
                          </span>
                        )}
                        {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
                        <span className="v2-card-meta">
                          <BadgeView badge={statusBadge(post)} />
                        </span>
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
