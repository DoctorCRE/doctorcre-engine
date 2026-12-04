import { useState } from "react";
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

const filters = [
  { id: "all", label: "All" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
] as const;
type Platform = (typeof filters)[number]["id"];

const reasonLabels: Record<string, string> = {
  new_template: "new template",
  video: "video",
  rotation_override: "rotation override",
  quality_warning: "quality warning",
  ai_detector_warning: "AI writing check",
};
const checkLabels: Record<string, string> = {
  compliance_firewall: "Firewall",
  writing_lint: "Writing",
  ai_writing_detector: "AI writing",
  visual_layout: "Visual check",
  visual_critic: "Visual critic",
  ai_image_detector: "Image check",
};
const refusals: Record<string, string> = {
  version_conflict:
    "This post changed while you were editing. Your text is kept. Save again to replace the new version.",
  review_closed: "The review window has closed for this post.",
  already_final: "This post is already final.",
  not_your_account: "Only the account owner can change this post.",
  identifier_found: "Remove client details from the text before saving.",
  blank_text: "Text cannot be blank.",
  reason_required: "Write a reason to cancel.",
  not_sent: "Not sent. Check the connection and try again.",
};
const refusal = (error: string) => refusals[error] ?? "Not saved. Try again.";

type Badge = { tone: "ok" | "warn" | "danger" | "quiet"; label: string };
function statusBadge(post: QueuePost, now: number): Badge {
  switch (post.status) {
    case "drafted":
      return {
        tone: "warn",
        label: `Needs approval: ${post.approval_reasons.map((reason) => reasonLabels[reason] ?? words(reason).toLowerCase()).join(", ")}`,
      };
    case "scheduled": {
      const hours = Math.max(1, Math.ceil((Date.parse(post.scheduled_at) - now) / 3_600_000));
      return { tone: "ok", label: `Auto-publishes in ${hours}h` };
    }
    case "publishing":
      return { tone: "quiet", label: "Publishing" };
    case "published":
      return { tone: "quiet", label: "Published" };
    case "failed":
      return { tone: "danger", label: post.reason ? `Failed: ${words(post.reason).toLowerCase()}` : "Failed" };
    case "cancelled": {
      const reason =
        post.reason === "approval_missing"
          ? "not approved in time"
          : post.reason === "handoff_missing"
            ? "not handed to the scheduler"
            : post.reason;
      return { tone: "quiet", label: reason ? `Cancelled: ${reason}` : "Cancelled" };
    }
  }
}

function checkBadges(post: QueuePost): Badge[] {
  const rotation: Badge = post.approval_reasons.includes("rotation_override")
    ? {
        tone: "warn",
        label: `Rotation: override${post.rotation_override_note ? `, ${post.rotation_override_note}` : ""}`,
      }
    : { tone: "ok", label: "Rotation: clear" };
  return [
    rotation,
    ...post.quality_checks.map((check): Badge => {
      const label = checkLabels[check.check_kind] ?? words(check.check_kind);
      if (check.result === "not_scored_short") return { tone: "quiet", label: `${label}: too short to score` };
      const score = check.score === null ? "" : ` ${Math.round(check.score * 100)}`;
      return check.result === "passed"
        ? { tone: "ok", label: `${label}: passed${score}` }
        : { tone: "warn", label: `${label}: flagged${score}` };
    }),
  ];
}

const BadgeView = ({ badge }: { badge: Badge }) => (
  <span className={`marketing-badge is-${badge.tone}`}>{badge.label}</span>
);

type Draft = { postId: string; baseVersion: number; body: string };

function Detail({
  post,
  allPartners,
  api,
  draft,
  setDraft,
  notice,
  setNotice,
  now,
}: {
  post: QueuePost;
  allPartners: boolean;
  api: Api;
  draft: Draft | null;
  setDraft: (draft: Draft | null) => void;
  notice: string;
  setNotice: (notice: string) => void;
  now: number;
}) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const open = !allPartners && post.can_review && (post.status === "drafted" || post.status === "scheduled");
  const editing = open && draft?.postId === post.id ? draft : null;
  const path = (action: string) => `/api/engine/marketing/posts/${encodeURIComponent(post.id)}/${action}`;

  const run = async (action: string, body: object, done: string) => {
    setBusy(true);
    setNotice("");
    const result = await api.save(path(action), body);
    if (result.ok) {
      await api.reloadQueue();
      if (action === "text") setDraft(null);
      if (action === "cancellation") setCancelling(false);
      setNotice(done);
    } else if (result.error === "version_conflict" && editing) {
      const latest = (await api.reloadQueue())?.posts.find((row) => row.id === post.id);
      if (latest?.text) setDraft({ ...editing, baseVersion: latest.text.version });
      setNotice(refusal(result.error));
    } else {
      if (result.error === "version_conflict") await api.reloadQueue();
      setNotice(refusal(result.error));
    }
    setBusy(false);
  };

  const idea = post.idea;
  return (
    <article className="marketing-detail" aria-label="Post detail">
      <header className="marketing-detail-head">
        <h2>
          {platformLabels[post.platform] ?? words(post.platform)} · {post.account_handle}
          {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
        </h2>
        <BadgeView badge={statusBadge(post, now)} />
      </header>
      <p className="marketing-muted">
        {centralDay(post.scheduled_at)} · {centralTime(post.scheduled_at)} · {words(post.format)}
        {post.template ? ` · ${post.template.name}` : ""}
      </p>
      <section className="marketing-preview" aria-label="Preview">
        {post.media.length > 0 && (
          <ol className="marketing-slides" aria-label="Post media">
            {post.media.map((media) => {
              const url = `/api/engine/marketing/media/${encodeURIComponent(media.document_id)}`;
              const slide = `Slide ${media.position}`;
              const image = media.media_type.startsWith("image/");
              return (
                <li key={media.position}>
                  {image ? <img src={url} alt={slide} /> : <iframe src={url} title={media.filename} />}
                  <span>{slide}</span>
                  {image ? (
                    <span className="marketing-muted">{media.filename}</span>
                  ) : (
                    <a href={url} target="_blank" rel="noopener">
                      Open {media.filename}
                    </a>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {editing ? (
          <form
            className="marketing-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void run("text", { base_version: editing.baseVersion, body: editing.body }, "Text saved.");
            }}
          >
            <label htmlFor="marketing-caption">Caption</label>
            <textarea
              id="marketing-caption"
              rows={8}
              value={editing.body}
              onChange={(event) => setDraft({ ...editing, body: event.target.value })}
            />
            <div className="marketing-actions">
              <button className="btn btn-primary" type="submit" disabled={busy}>
                Save text
              </button>
              <button className="btn" type="button" disabled={busy} onClick={() => setDraft(null)}>
                Discard edits
              </button>
            </div>
          </form>
        ) : (
          <p className="marketing-caption">{post.text?.body ?? "No text yet."}</p>
        )}
      </section>
      {notice && (
        <p className="marketing-feedback" role="status">
          {notice}
        </p>
      )}
      {!post.can_review && <p className="marketing-muted">Read only. Owned by {post.owner.name}.</p>}
      {open && !editing && (
        <div className="marketing-actions">
          {post.status === "drafted" && post.text && (
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy}
              onClick={() => post.text && void run("approval", { text_version: post.text.version }, "Approved.")}
            >
              Approve
            </button>
          )}
          {post.text && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => {
                setNotice("");
                if (post.text) setDraft({ postId: post.id, baseVersion: post.text.version, body: post.text.body });
              }}
            >
              Edit text
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => setCancelling(!cancelling)}>
            Cancel post
          </button>
        </div>
      )}
      {open && cancelling && (
        <form
          className="marketing-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void run("cancellation", { reason: reason.trim() }, "Post cancelled.");
          }}
        >
          <label htmlFor="marketing-cancel-reason">Reason</label>
          <input id="marketing-cancel-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
          <div className="marketing-actions">
            <button className="btn btn-danger" type="submit" disabled={busy || !reason.trim()}>
              Confirm cancel
            </button>
          </div>
        </form>
      )}
      <section aria-label="Checks">
        <h3>Checks</h3>
        <div className="marketing-badges">
          {checkBadges(post).map((badge) => (
            <BadgeView key={badge.label} badge={badge} />
          ))}
        </div>
      </section>
      {idea && (
        <section aria-label="Why this angle">
          <h3>Why this angle</h3>
          <dl className="marketing-facts">
            <dt>Angle</dt>
            <dd>{idea.angle}</dd>
            {idea.hook && (
              <>
                <dt>Hook</dt>
                <dd>{idea.hook}</dd>
              </>
            )}
            {idea.pillar && (
              <>
                <dt>Pillar</dt>
                <dd>{idea.pillar}</dd>
              </>
            )}
            <dt>Builds on</dt>
            <dd>
              {idea.is_exploration
                ? "Exploration, a new direction"
                : idea.builds_on_idea_id
                  ? `An earlier idea${idea.what_changed ? `: ${idea.what_changed}` : ""}`
                  : "A first idea"}
            </dd>
            {idea.sources.length > 0 && (
              <>
                <dt>Sources</dt>
                <dd>
                  {idea.sources
                    .map((source) => (source.item_id ? "Approved knowledge" : "Recent activity pattern"))
                    .join(", ")}
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
    </article>
  );
}

export function Queue({
  read,
  api,
  allPartners,
  reload,
}: {
  read: Read<MarketingQueue>;
  api: Api;
  allPartners: boolean;
  reload: () => void;
}) {
  const [platform, setPlatform] = useState<Platform>("all");
  const [needsApproval, setNeedsApproval] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState("");

  const toolbar = (
    <div className="marketing-toolbar">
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
  const days = new Map<string, QueuePost[]>();
  for (const post of posts)
    days.set(centralDay(post.scheduled_at), [...(days.get(centralDay(post.scheduled_at)) ?? []), post]);
  const current = posts.find((post) => post.id === selected) ?? posts[0];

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
                        aria-current={post.id === current?.id}
                        onClick={() => {
                          setSelected(post.id);
                          setNotice("");
                        }}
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
          {current && (
            <Detail
              key={current.id}
              post={current}
              allPartners={allPartners}
              api={api}
              draft={draft}
              setDraft={setDraft}
              notice={notice}
              setNotice={setNotice}
              now={now}
            />
          )}
        </div>
      )}
    </>
  );
}
