import { useEffect, useRef, useState } from "react";
import { words } from "./knowledge-values.tsx";
import { type Api, centralDay, centralTime, platformLabels, type QueuePost } from "./marketing.tsx";
import { captionDiff } from "./marketing-calendar-model.ts";

const reasonLabels: Record<string, string> = {
  new_template: "new template",
  video: "video",
  rotation_override: "rotation override",
  quality_warning: "quality warning",
  ai_detector_warning: "AI writing check",
};
const failureLabels: Record<string, string> = {
  needs_sign_in: "the account needed a new sign-in",
  delivery_unconfirmed: "we could not confirm it went out. Check the platform before posting again.",
  brand_firewall: "it crossed the brand firewall",
  media_not_ready: "the video was still processing",
  media_refused: "the platform refused the media",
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

export type Badge = { tone: "ok" | "warn" | "danger" | "info" | "quiet"; label: string };
export function statusBadge(post: QueuePost, now: number): Badge {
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
    case "failed": {
      if (!post.reason) return { tone: "danger", label: "Failed" };
      const platform = /^(linkedin|facebook|instagram|x)_refused_[0-9]{3}$/.exec(post.reason)?.[1];
      const reason = platform
        ? `${platformLabels[platform]} refused it`
        : Object.hasOwn(failureLabels, post.reason)
          ? failureLabels[post.reason]
          : words(post.reason).toLowerCase();
      return { tone: "danger", label: `Failed: ${reason}` };
    }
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

export const BadgeView = ({ badge }: { badge: Badge }) => (
  <span className={`marketing-badge is-${badge.tone}`}>{badge.label}</span>
);

export const mediaUrl = (documentId: string) => `/api/engine/marketing/media/${encodeURIComponent(documentId)}`;
export const isImage = (media: { media_type: string }) => media.media_type.startsWith("image/");
export const mediaTag = (media: { media_type: string }) =>
  media.media_type === "application/pdf" ? "PDF" : media.media_type.startsWith("video/") ? "Video" : "File";

const share = (value: number) => `${Math.round(value * 100)}%`;
const findingTexts = (findings: unknown) =>
  (Array.isArray(findings) ? findings : []).flatMap((finding: unknown) =>
    typeof finding === "string"
      ? [finding]
      : typeof finding === "object" && finding && "pattern" in finding && typeof finding.pattern === "string"
        ? [finding.pattern]
        : [],
  );

type Check = { badge: Badge; facts: string[]; findings: string[] };
function checks(post: QueuePost): Check[] {
  const override = post.approval_reasons.includes("rotation_override");
  const rotation: Check = {
    badge: override
      ? {
          tone: "warn",
          label: `Rotation: override${post.rotation_override_note ? `, ${post.rotation_override_note}` : ""}`,
        }
      : { tone: "ok", label: "Rotation: clear" },
    facts: [],
    findings: [],
  };
  return [
    rotation,
    ...post.quality_checks.map((check): Check => {
      const label = checkLabels[check.check_kind] ?? words(check.check_kind);
      const findings = findingTexts(check.findings);
      const detector = check.check_kind === "ai_writing_detector";
      const detectorFacts = [
        ...(detector && check.threshold !== null ? [`Threshold ${share(check.threshold)}`] : []),
        ...(detector && check.word_count !== null ? [`${check.word_count} words`] : []),
      ];
      if (check.result === "not_scored_short")
        return { badge: { tone: "quiet", label: `${label}: too short to score` }, facts: detectorFacts, findings };
      const score = check.score === null ? "" : ` ${Math.round(check.score * 100)}`;
      const facts = [...(check.score === null ? [] : [`Score ${share(check.score)}`]), ...detectorFacts];
      return {
        badge:
          check.result === "passed"
            ? { tone: "ok", label: `${label}: passed${score}` }
            : { tone: "warn", label: `${label}: flagged${score}` },
        facts,
        findings,
      };
    }),
  ];
}

function Slides({ post }: { post: QueuePost }) {
  const [index, setIndex] = useState(0);
  const media = post.media;
  const total = media.length;
  if (total === 0) return null;
  if (total === 1) {
    const [only] = media;
    if (!only) return null;
    const url = mediaUrl(only.document_id);
    return (
      <div className="marketing-slide">
        {isImage(only) ? <img src={url} alt="Slide 1" /> : <iframe src={url} title={only.filename} />}
        <span className="marketing-muted">{only.filename}</span>
        {!isImage(only) && (
          <a href={url} target="_blank" rel="noopener">
            Open {only.filename}
          </a>
        )}
      </div>
    );
  }
  const current = media[Math.min(index, total - 1)];
  if (!current) return null;
  const step = (by: number) => setIndex((index + by + total) % total);
  const url = mediaUrl(current.document_id);
  const label = `Slide ${index + 1} of ${total}`;
  return (
    <section
      className="marketing-switcher"
      aria-label="Slides"
      aria-roledescription="carousel"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          step(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="marketing-slide" aria-live="polite">
        {isImage(current) ? <img src={url} alt={label} /> : <iframe src={url} title={current.filename} />}
        {!isImage(current) && (
          <a href={url} target="_blank" rel="noopener">
            Open {current.filename}
          </a>
        )}
      </div>
      <div className="marketing-slider">
        <button className="btn" type="button" onClick={() => step(-1)}>
          Previous
        </button>
        <span className="marketing-muted">{label}</span>
        <button className="btn" type="button" onClick={() => step(1)}>
          Next
        </button>
      </div>
      <ol className="marketing-thumbs" aria-label="All slides">
        {media.map((item, position) => (
          <li key={item.position}>
            <button
              type="button"
              aria-label={`Show slide ${position + 1}`}
              aria-current={position === index}
              onClick={() => setIndex(position)}
            >
              {isImage(item) ? (
                <img src={mediaUrl(item.document_id)} alt="" loading="lazy" />
              ) : (
                <span className="marketing-tag">{mediaTag(item)}</span>
              )}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Changes({ before, after }: { before: string; after: string }) {
  let offset = 0;
  const runs = captionDiff({ before, after }).map((run) => {
    const key = `${run.kind}:${offset}`;
    offset += run.text.length;
    return { ...run, key };
  });
  return (
    <section className="marketing-changes" aria-label="Changes">
      <h3>Changes</h3>
      {runs.every((run) => run.kind === "same") ? (
        <p className="marketing-muted">No changes yet.</p>
      ) : (
        <p className="marketing-diff">
          {runs.map(({ kind, text, key }) =>
            kind === "removed" ? (
              <del key={key}>{text}</del>
            ) : kind === "added" ? (
              <ins key={key}>{text}</ins>
            ) : (
              <span key={key}>{text}</span>
            ),
          )}
        </p>
      )}
    </section>
  );
}

function Sources({ sources }: { sources: NonNullable<QueuePost["idea"]>["sources"] }) {
  return sources.map((source, index) => (
    <span key={source.item_id ?? source.spike_key ?? index}>
      {index > 0 && ", "}
      {source.item_id && source.title ? (
        <a href={`/knowledge?item=${encodeURIComponent(source.item_id)}`}>{source.title}</a>
      ) : source.item_id ? (
        "Approved knowledge"
      ) : (
        "Recent activity pattern"
      )}
    </span>
  ));
}

export type Draft = { postId: string; baseVersion: number; body: string };

export function Review({
  post,
  allPartners,
  mine,
  api,
  draft,
  setDraft,
  notice,
  setNotice,
  now,
  onClose,
}: {
  post: QueuePost;
  allPartners: boolean;
  mine: boolean;
  api: Api;
  draft: Draft | null;
  setDraft: (draft: Draft | null) => void;
  notice: string;
  setNotice: (notice: string) => void;
  now: number;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const root = useRef<HTMLElement>(null);
  const open = mine && post.can_review && (post.status === "drafted" || post.status === "scheduled");
  const editing = open && draft?.postId === post.id ? draft : null;
  const path = (action: string) => `/api/engine/marketing/posts/${encodeURIComponent(post.id)}/${action}`;

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    root.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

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
    <article className="marketing-detail" aria-label="Post detail" ref={root} tabIndex={-1}>
      <header className="marketing-detail-head">
        <h2>
          {platformLabels[post.platform] ?? words(post.platform)} · {post.account_handle}
          {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
        </h2>
        <BadgeView badge={statusBadge(post, now)} />
        <button className="btn btn-quiet" type="button" onClick={onClose}>
          Close
        </button>
      </header>
      <p className="marketing-muted">
        {centralDay(post.scheduled_at)} · {centralTime(post.scheduled_at)} · {words(post.format)}
        {post.template ? ` · ${post.template.name}` : ""}
      </p>
      <section className="marketing-preview" aria-label="Preview">
        <Slides key={post.id} post={post} />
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
            <Changes before={post.text?.body ?? ""} after={editing.body} />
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
        <ul className="marketing-checks">
          {checks(post).map(({ badge, facts, findings }) => (
            <li key={badge.label}>
              <details>
                <summary>
                  <BadgeView badge={badge} />
                </summary>
                <ul className="marketing-findings">
                  {facts.length > 0 && <li>{facts.join(" · ")}</li>}
                  {findings.map((finding) => (
                    <li key={finding}>{finding}</li>
                  ))}
                  {facts.length + findings.length === 0 && <li>No findings</li>}
                </ul>
              </details>
            </li>
          ))}
        </ul>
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
                  <Sources sources={idea.sources} />
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
    </article>
  );
}
