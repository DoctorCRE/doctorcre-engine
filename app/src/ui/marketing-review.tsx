import { useEffect, useEffectEvent, useRef, useState } from "react";
import { centralInstant } from "./central-time.ts";
import { words } from "./knowledge-values.tsx";
import {
  type Api,
  centralDay,
  centralTime,
  type MarketingQueue,
  platformLabels,
  type QueuePost,
} from "./marketing.tsx";
import { Annotator, VisualComparison } from "./marketing-annotator.tsx";
import {
  captionDiff,
  openRevisions,
  queueShortcut,
  scheduleInput,
  schedulePresets,
} from "./marketing-calendar-model.ts";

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
  visual_revision_open: "Finish or dismiss the open image revision before approving.",
  post_paused: "Resume this post before approving.",
  past_schedule: "Pick a future date and time.",
  empty_revision: "Add a pin, mark, or note before requesting an image revision.",
  media_not_found: "That slide is no longer attached to this post.",
  before_engine_publishes_from: "Pick a time on or after this account’s direct publishing cut-over.",
  after_engine_publishes_from: "Pick a time before this account’s direct publishing cut-over.",
};
const refusal = (error: string) => refusals[error] ?? "Not saved. Try again.";
const failureLabels: Record<string, string> = {
  needs_sign_in: "the account needed a new sign-in",
  delivery_unconfirmed: "we could not confirm it went out. Check the platform before posting again.",
  brand_firewall: "it crossed the brand firewall",
  media_not_ready: "the video was still processing",
  media_refused: "the platform refused the media",
};
function failure(reason: string) {
  const refusedBy = /^([a-z]+)_refused_\d{3}$/.exec(reason)?.[1];
  if (refusedBy) return `${platformLabels[refusedBy] ?? words(refusedBy)} refused it`;
  return failureLabels[reason] ?? words(reason).toLowerCase();
}

export type Badge = {
  tone: "ok" | "warn" | "danger" | "info" | "quiet";
  label: string;
  icon?: "check" | "pause";
};
export function statusBadge(post: QueuePost): Badge {
  const revisions = openRevisions(post);
  if (revisions.length) return { tone: "danger", label: `Visual revision (${revisions.length})` };
  if (post.paused_at) return { tone: "quiet", label: "Paused", icon: "pause" };
  switch (post.status) {
    case "drafted":
      return { tone: "warn", label: "Needs approval" };
    case "scheduled":
      return post.approved_latest
        ? { tone: "ok", label: `Approved · ${centralTime(post.scheduled_at)}`, icon: "check" }
        : {
            tone: post.approval_mode === "auto_window" ? "ok" : "quiet",
            label: `Scheduled · ${centralTime(post.scheduled_at)}`,
          };
    case "publishing":
      return { tone: "quiet", label: "Publishing" };
    case "published":
      return { tone: "quiet", label: "Published" };
    case "failed":
      return { tone: "danger", label: post.reason ? `Failed: ${failure(post.reason)}` : "Failed" };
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

function Checkmark() {
  return (
    <svg className="marketing-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="m3 8.5 3 3 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const BadgeView = ({ badge }: { badge: Badge }) => (
  <span className={`marketing-badge is-${badge.tone}`}>
    {badge.icon === "check" && <Checkmark />}
    {badge.icon === "pause" && (
      <svg className="marketing-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M4 3h3v10H4zm5 0h3v10H9z" />
      </svg>
    )}
    {badge.label}
  </span>
);

const mediaUrl = (documentId: string) => `/api/engine/marketing/media/${encodeURIComponent(documentId)}`;
const isImage = (media: { media_type: string }) => media.media_type.startsWith("image/");
const mediaTag = (media: { media_type: string }) =>
  media.media_type === "application/pdf" ? "PDF" : media.media_type.startsWith("video/") ? "Video" : "File";

export function Thumbnail({ post }: { post: QueuePost }) {
  const image = post.media.find(isImage);
  if (image) return <img className="marketing-thumb" src={mediaUrl(image.document_id)} alt="" loading="lazy" />;
  const [first] = post.media;
  return first ? <span className="marketing-tag">{mediaTag(first)}</span> : null;
}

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

type Media = QueuePost["media"][number];

function Slide({
  post,
  media,
  label,
  onAnnotate,
}: {
  post: QueuePost;
  media: Media;
  label: string;
  onAnnotate: (() => void) | undefined;
}) {
  const url = mediaUrl(media.document_id);
  const revision = post.visual_revisions
    .filter(
      ({ status, position, replaced_document_id }) =>
        status === "resolved" && position === media.position && replaced_document_id === media.document_id,
    )
    .sort((a, b) => (b.resolved_at ?? b.requested_at).localeCompare(a.resolved_at ?? a.requested_at))[0];
  const image = <img src={url} alt={label} />;
  return (
    <div className="marketing-slide" aria-live="polite">
      {!isImage(media) ? (
        <>
          <iframe src={url} title={media.filename} />
          <a href={url} target="_blank" rel="noopener">
            Open {media.filename}
          </a>
        </>
      ) : revision ? (
        <VisualComparison
          key={revision.id}
          original={mediaUrl(revision.document_id)}
          replacement={url}
          revision={revision}
          alt={label}
          onAnnotate={onAnnotate}
        />
      ) : onAnnotate ? (
        <button className="marketing-image-button" type="button" aria-label="Annotate this image" onClick={onAnnotate}>
          {image}
        </button>
      ) : (
        image
      )}
      <span className="marketing-muted">{media.filename}</span>
    </div>
  );
}

function Slides({
  post,
  index,
  setIndex,
  onAnnotate,
}: {
  post: QueuePost;
  index: number;
  setIndex: (index: number) => void;
  onAnnotate: (() => void) | undefined;
}) {
  const total = post.media.length;
  const current = post.media[index];
  if (!current) return null;
  const step = (by: number) => setIndex((index + by + total) % total);
  const label = total === 1 ? "Slide 1" : `Slide ${index + 1} of ${total}`;
  const slide = <Slide key={current.position} post={post} media={current} label={label} onAnnotate={onAnnotate} />;
  if (total === 1) return slide;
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
      {slide}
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
        {post.media.map((item, position) => (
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

export type Draft = { baseVersion: number; body: string };

export function Review({
  post,
  allPartners,
  mine,
  api,
  draft,
  setDraft,
  notice,
  setNotice,
  posts,
  onAdvance,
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
  posts: QueuePost[];
  onAdvance: (latest: MarketingQueue, message: string) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"cancel" | "schedule" | null>(null);
  const [reason, setReason] = useState("");
  const [time, setTime] = useState(() => scheduleInput(post.scheduled_at));
  const [index, setIndex] = useState(0);
  const [annotationPosition, setAnnotationPosition] = useState<number | null>(null);
  const root = useRef<HTMLElement>(null);
  const open = mine && post.can_review && (post.status === "drafted" || post.status === "scheduled");
  const editing = open ? draft : null;
  const revisions = openRevisions(post);
  const blocked = revisions.length ? refusals.visual_revision_open : post.paused_at ? refusals.post_paused : undefined;
  const slideIndex = Math.max(0, Math.min(index, post.media.length - 1));
  const slide = post.media[slideIndex];
  const image = slide && isImage(slide) ? slide : undefined;
  const annotatedImage = post.media.find(({ position }) => position === annotationPosition);
  const annotatedRevision = revisions.find(({ position }) => position === annotationPosition);
  const allChecks = checks(post);
  const flagged = allChecks.filter(({ badge }) => badge.tone === "warn").length;

  const run = async (action: string, body: object | undefined, done: string, advance = false) => {
    setBusy(true);
    setNotice("");
    const path = `/api/engine/marketing/posts/${encodeURIComponent(post.id)}/${action}`;
    const result = body ? await api.save(path, body) : await api.remove(path);
    if (result.ok) {
      if (action === "text") setDraft(null);
      if (action === "cancellation" || action === "schedule") setPanel(null);
      if (action.startsWith("visual-revision")) setAnnotationPosition(null);
      const latest = await api.reloadQueue();
      if (advance && latest) onAdvance(latest, done);
      else setNotice(done);
    } else {
      if (result.error === "version_conflict") {
        const latest = (await api.reloadQueue())?.posts.find((row) => row.id === post.id);
        if (latest?.text && editing) setDraft({ ...editing, baseVersion: latest.text.version });
      } else if (result.error === "visual_revision_open" || result.error === "post_paused") {
        await api.reloadQueue();
      }
      setNotice(refusal(result.error));
    }
    setBusy(false);
  };

  const approve = () => {
    if (!open || !post.text || blocked || editing || busy || post.approved_latest) return;
    void run("approval", { text_version: post.text.version }, "Approved.", true);
  };
  const pause = () => {
    if (!open || busy) return;
    const paused = !post.paused_at;
    void run("pause", { paused }, paused ? "Post paused." : "Post resumed.", paused);
  };
  const annotate = (position: number) => {
    setNotice("");
    setAnnotationPosition(position);
  };
  const schedule = (scheduled_at: string) => {
    if (Date.parse(scheduled_at) <= Date.now()) {
      setNotice(refusal("past_schedule"));
      return;
    }
    void run(
      "schedule",
      { scheduled_at },
      `Time changed to ${centralDay(scheduled_at)} at ${centralTime(scheduled_at)} Central.`,
    );
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (annotationPosition !== null || event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (!busy) onClose();
      return;
    }
    switch (queueShortcut(event)) {
      case "a":
        approve();
        break;
      case "p":
        pause();
        break;
    }
  });
  useEffect(() => {
    root.current?.focus();
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const idea = post.idea;
  const length = editing ? Array.from(editing.body).length : 0;
  const overLimit = post.platform === "x" && length > 280;
  return (
    <article className="marketing-detail" aria-label="Post detail" ref={root} tabIndex={-1}>
      <header className="marketing-detail-head">
        <div className="marketing-detail-title">
          <h2>
            {platformLabels[post.platform] ?? words(post.platform)} · {post.account_handle}
            {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
          </h2>
          <p className="marketing-muted">
            {centralDay(post.scheduled_at)} · {centralTime(post.scheduled_at)}
          </p>
        </div>
        <BadgeView badge={statusBadge(post)} />
        <button className="btn btn-quiet" type="button" onClick={onClose}>
          Close
        </button>
        {notice && annotationPosition === null && panel === null && (
          <p className="marketing-feedback" role="status">
            {notice}
          </p>
        )}
      </header>
      {revisions.length > 0 && (
        <section className="marketing-revision-banner" aria-label="Open image revisions">
          {revisions.map((revision) => {
            const slot = post.media.findIndex(({ position }) => position === revision.position);
            return (
              <div className="marketing-revision-line" key={revision.id}>
                <div>
                  <strong>{slot === -1 ? "Image revision requested" : `Slide ${slot + 1} revision requested`}</strong>
                  {revision.note && <p>{revision.note}</p>}
                </div>
                {open && slot !== -1 && (
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setIndex(slot);
                      annotate(revision.position);
                    }}
                  >
                    View revision
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
      <section className="marketing-preview" aria-label="Preview">
        <Slides
          post={post}
          index={slideIndex}
          setIndex={setIndex}
          onAnnotate={open && image && !busy ? () => annotate(image.position) : undefined}
        />
        {editing ? (
          <form
            className="marketing-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void run("text", { base_version: editing.baseVersion, body: editing.body }, "Text saved.");
            }}
          >
            <div className="marketing-caption-label">
              <label htmlFor="marketing-caption">Caption</label>
              <output id="marketing-caption-count" className={overLimit ? "is-danger" : undefined}>
                {post.platform === "x" ? `${length} / 280 characters` : `${length} characters`}
              </output>
            </div>
            <textarea
              id="marketing-caption"
              aria-describedby="marketing-caption-count"
              aria-invalid={overLimit || undefined}
              rows={8}
              value={editing.body}
              disabled={busy}
              onChange={(event) => setDraft({ ...editing, body: event.target.value })}
            />
            <Changes before={post.text?.body ?? ""} after={editing.body} />
            <div className="marketing-actions">
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || Boolean(blocked) || !editing.body.trim() || overLimit}
                aria-describedby={blocked ? "marketing-approval-block" : undefined}
                onClick={() =>
                  void run(
                    "text",
                    { base_version: editing.baseVersion, body: editing.body, approve: true },
                    "Draft saved and approved.",
                    true,
                  )
                }
              >
                <Checkmark /> Save &amp; Approve
              </button>
              <button className="btn" type="submit" disabled={busy || !editing.body.trim()}>
                Save draft
              </button>
              <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => setDraft(null)}>
                Discard edits
              </button>
            </div>
          </form>
        ) : (
          <div className="marketing-caption">
            <p>{post.text?.body ?? "No text yet."}</p>
            {open && post.text && (
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => {
                  setNotice("");
                  if (post.text) setDraft({ baseVersion: post.text.version, body: post.text.body });
                }}
              >
                Edit text
              </button>
            )}
          </div>
        )}
      </section>
      {!post.can_review && <p className="marketing-muted">Read only. Owned by {post.owner.name}.</p>}
      {open && blocked && (
        <p className="marketing-muted" id="marketing-approval-block">
          {blocked}
        </p>
      )}
      {post.status === "drafted" && !blocked && post.approval_reasons.length > 0 && (
        <p className="marketing-muted">
          Approval required for{" "}
          {post.approval_reasons.map((reason) => reasonLabels[reason] ?? words(reason).toLowerCase()).join(", ")}.
        </p>
      )}
      <details className="marketing-quality" aria-label="Checks">
        <summary className={`marketing-badge is-${flagged ? "warn" : "ok"}`}>
          {flagged ? `${flagged} ${flagged === 1 ? "check" : "checks"} flagged` : "All checks passed"}
        </summary>
        <ul className="marketing-checks">
          {allChecks.map(({ badge, facts, findings }) => (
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
      </details>
      <p className="marketing-muted">
        {words(post.format)}
        {post.template ? ` · ${post.template.name}` : ""}
      </p>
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
      {open && (
        <footer className="marketing-review-actions">
          {notice && panel && annotationPosition === null && (
            <p className="marketing-feedback" role="status">
              {notice}
            </p>
          )}
          {panel === "schedule" && (
            <form
              className="marketing-editor marketing-schedule"
              aria-label="Change publish time"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  schedule(centralInstant(time));
                } catch {
                  setNotice("Choose a valid Central time outside the daylight-saving clock change.");
                }
              }}
            >
              <fieldset className="marketing-actions" aria-label="Schedule presets" disabled={busy}>
                {schedulePresets({ now: new Date(), post, posts }).map(({ label, at }) => (
                  <button key={label} className="btn" type="button" disabled={busy} onClick={() => schedule(at)}>
                    {label}
                  </button>
                ))}
              </fieldset>
              <label htmlFor="marketing-schedule-time">Publish time (Central)</label>
              <div className="marketing-actions">
                <input
                  id="marketing-schedule-time"
                  type="datetime-local"
                  required
                  value={time}
                  disabled={busy}
                  onChange={(event) => setTime(event.currentTarget.value)}
                />
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  Save time
                </button>
              </div>
            </form>
          )}
          {panel === "cancel" && (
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
          <div className="marketing-actions">
            {post.text && (!post.approved_latest || blocked) && (
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || Boolean(blocked) || Boolean(editing)}
                aria-describedby={blocked ? "marketing-approval-block" : undefined}
                onClick={approve}
              >
                <Checkmark /> Approve
              </button>
            )}
            {image && (
              <button className="btn" type="button" disabled={busy} onClick={() => annotate(image.position)}>
                Annotate image
              </button>
            )}
            <button className="btn" type="button" disabled={busy} onClick={pause}>
              {post.paused_at ? "Resume" : "Pause"}
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy}
              aria-expanded={panel === "schedule"}
              onClick={() => {
                setNotice("");
                setTime(scheduleInput(post.scheduled_at));
                setPanel(panel === "schedule" ? null : "schedule");
              }}
            >
              Change time
            </button>
            <button
              className="btn btn-quiet marketing-cancel-post"
              type="button"
              disabled={busy}
              aria-expanded={panel === "cancel"}
              onClick={() => setPanel(panel === "cancel" ? null : "cancel")}
            >
              Cancel post
            </button>
          </div>
        </footer>
      )}
      {open && annotatedImage && (
        <Annotator
          src={mediaUrl(annotatedRevision?.document_id ?? annotatedImage.document_id)}
          revision={annotatedRevision}
          busy={busy}
          feedback={notice}
          onClose={() => {
            setNotice("");
            setAnnotationPosition(null);
          }}
          onSubmit={(note, annotations) =>
            void run(
              "visual-revision",
              { position: annotatedImage.position, note, annotations },
              "Image revision requested.",
              true,
            )
          }
          onDismiss={() =>
            void run(`visual-revision/${annotatedImage.position}`, undefined, "Image revision dismissed.")
          }
        />
      )}
    </article>
  );
}
