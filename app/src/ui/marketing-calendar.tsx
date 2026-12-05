import { words } from "./knowledge-values.tsx";
import { centralDay, centralTime, platformLabels, type QueuePost } from "./marketing.tsx";
import { calendarDays } from "./marketing-calendar-model.ts";
import { BadgeView, isImage, mediaTag, mediaUrl, statusBadge } from "./marketing-review.tsx";

function Thumbnail({ post }: { post: QueuePost }) {
  const image = post.media.find(isImage);
  if (image)
    return (
      <img
        className="marketing-thumb"
        src={mediaUrl(image.document_id)}
        alt={`Slide 1 of ${post.media.length}`}
        loading="lazy"
      />
    );
  const [first] = post.media;
  return first ? <span className="marketing-tag">{mediaTag(first)}</span> : null;
}

export function Calendar({
  week,
  posts,
  today,
  allPartners,
  selected,
  open,
  now,
}: {
  week: string;
  posts: QueuePost[];
  today: string;
  allPartners: boolean;
  selected: string | null;
  open: (id: string) => void;
  now: number;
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
            <h3>{day === today ? `${label} · Today` : label}</h3>
            {post_ids.length === 0 ? (
              <p className="marketing-muted">No posts</p>
            ) : (
              <ul>
                {post_ids.map((id) => {
                  const post = byId.get(id);
                  if (!post) return null;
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
                          {platformLabels[post.platform] ?? words(post.platform)} · {centralTime(post.scheduled_at)}
                        </span>
                        {allPartners && <span className="marketing-muted">{post.owner.name}</span>}
                        <span className="marketing-row-text">{post.text?.body ?? "No text yet."}</span>
                        <BadgeView badge={statusBadge(post, now)} />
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
