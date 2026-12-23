import { Fragment, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { humanVoiceFindings } from "../../../shared/human-voice.ts";
import { centralInstant } from "./central-time.ts";
import { openDoc, setDocFocus } from "./doc-companion.ts";
import { words } from "./knowledge-values.tsx";
import type { Api, MarketingQueue, QueuePost } from "./marketing.tsx";
import { platformLabels } from "./marketing-ads-model.ts";
import { Annotator, VisualComparison } from "./marketing-annotator.tsx";
import {
  captionDiff,
  openRevisions,
  queueShortcut,
  scheduleInput,
  schedulePresets,
} from "./marketing-calendar-model.ts";
import { centralDay, centralTime, glyph, useMedia } from "./marketing-display.tsx";
import { feedFold, hasFeedFold } from "./marketing-view.ts";
import { toast } from "./primitives/index.ts";

const reasonLabels: Record<string, string> = {
  new_template: "new template",
  video: "video",
  rotation_override: "rotation override",
  quality_warning: "quality warning",
  ai_detector_warning: "AI writing check",
};
const qualityFlags = new Set(["quality_warning", "ai_detector_warning"]);
const longWeekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "America/Chicago" });

function joinReasonLabels(reasons: readonly string[]): string {
  const items = reasons.map((reason) => reasonLabels[reason] ?? words(reason).toLowerCase());
  const first = items[0];
  if (!first) return "";
  if (items.length === 1) return first;
  if (items.length === 2) return `${first} and ${items[1] ?? ""}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1) ?? ""}`;
}

function isQualityFlagged(post: Pick<QueuePost, "status" | "approval_reasons">): boolean {
  return (
    (post.status === "drafted" || post.status === "scheduled") &&
    post.approval_reasons.some((reason) => qualityFlags.has(reason))
  );
}

function rewritingNotice(post: Pick<QueuePost, "approval_reasons">): string {
  const flags = post.approval_reasons.filter((reason) => qualityFlags.has(reason));
  return `Being rewritten: ${joinReasonLabels(flags)}.`;
}

function publishUnlessObjected(post: Pick<QueuePost, "scheduled_at" | "approval_reasons">): string {
  const schedule = `Publishes ${longWeekday.format(new Date(post.scheduled_at))} ${centralTime(post.scheduled_at)} unless you object.`;
  const notes = joinReasonLabels(post.approval_reasons.filter((reason) => !qualityFlags.has(reason)));
  return notes ? `${schedule} Flagged: ${notes}.` : schedule;
}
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
  guidance_changed: "The guidance for this post changed. Cancel it and prepare a fresh draft.",
  review_closed: "The review window has closed for this post.",
  already_final: "This post is already final.",
  not_your_account: "Only the account owner can change this post.",
  identifier_found: "Remove client details from the text before saving.",
  blank_text: "Text cannot be blank.",
  writing_flagged: "Revise the wording before approving or updating a scheduled caption.",
  reason_required: "Write a reason to cancel.",
  not_sent: "Not sent. Check the connection and try again.",
  visual_revision_open: "Finish or dismiss the open image revision before approving.",
  quality_flagged: "This post is being rewritten to pass quality checks before it can publish.",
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

export type Badge = { tone: "ok" | "warn" | "danger" | "info" | "hold" | "quiet"; label: string };

/** The one status tag a post carries on its tile, row and pane. */
export function statusBadge(post: QueuePost): Badge {
  const revisions = openRevisions(post).length;
  if (revisions)
    return { tone: "danger", label: revisions === 1 ? "Image revision" : `Image revisions (${revisions})` };
  if (post.paused_at) return { tone: "hold", label: "Paused" };
  switch (post.status) {
    case "drafted":
      return { tone: "warn", label: "Needs approval" };
    case "scheduled":
      return post.approved_latest ? { tone: "info", label: "Approved" } : { tone: "warn", label: "Needs approval" };
    case "publishing":
      return { tone: "info", label: "Publishing" };
    case "published":
      return { tone: "ok", label: "Published" };
    case "failed":
      return { tone: "danger", label: "Failed" };
    case "cancelled":
      return { tone: "quiet", label: "Cancelled" };
  }
}

/** Why a failed or cancelled post stopped, in plain words. */
export function statusReason(post: QueuePost): string | null {
  if (post.status === "failed") return post.reason ? `Failed: ${failure(post.reason)}` : null;
  if (post.status !== "cancelled" || !post.reason) return null;
  const reason =
    post.reason === "approval_missing"
      ? "not approved in time"
      : post.reason === "handoff_missing"
        ? "not handed to the scheduler"
        : post.reason;
  return `Cancelled: ${reason}`;
}

export const BadgeView = ({ badge }: { badge: Badge }) =>
  badge.tone === "quiet" ? (
    <span className="v2-tag">{badge.label}</span>
  ) : (
    <span className="v2-tag" data-status={badge.tone}>
      <span className="v2-status-glyph" aria-hidden="true" />
      {badge.label}
    </span>
  );

const mediaUrl = (documentId: string) => `/api/engine/marketing/media/${encodeURIComponent(documentId)}`;
const isImage = (media: { media_type: string }) => media.media_type.startsWith("image/");
const isVideo = (media: { media_type: string }) => media.media_type.startsWith("video/");
const mediaTag = (media: { media_type: string }) =>
  media.media_type === "application/pdf" ? "PDF" : isVideo(media) ? "Video" : "File";

export function captionOf(post: QueuePost) {
  const body = post.text?.body.trim().replace(/^(?:demo )?post \d+\.\s*/i, "");
  const subject = body?.split(/\n|(?<=[.!?])\s/, 1)[0] || post.idea?.hook || "No text yet.";
  if (subject.length <= 72 && /^\p{L}[\p{L}-]*\s+\p{L}[\p{L}-]*\.$/u.test(subject)) return subject.slice(0, -1);
  return subject.length > 72 ? `${subject.slice(0, 72).replace(/\s+\S*$/, "")}…` : subject;
}

/** A 5:4 tile face: the first image, or the opening words on a quiet fill. */
export function Thumbnail({ post }: { post: QueuePost }) {
  const image = post.media.find(isImage);
  const caption = captionOf(post);
  if (image)
    return (
      <>
        <img
          className="marketing-thumb"
          width={500}
          height={400}
          src={mediaUrl(image.document_id)}
          alt=""
          loading="lazy"
        />
        <span className="sr-only marketing-image-caption">{caption}</span>
      </>
    );
  const [first] = post.media;
  if (post.media.some(isVideo))
    return (
      <span className="marketing-thumb is-video">
        {glyph("M8 5l12 7-12 7z")}
        <span className="marketing-thumb-kind">Video</span>
        <span className="sr-only">{caption}</span>
      </span>
    );
  return (
    <span className="marketing-thumb is-text">
      <span className="marketing-thumb-words">{caption}</span>
      {first && <span className="marketing-thumb-kind">{mediaTag(first)}</span>}
    </span>
  );
}

const share = (value: number) => `${Math.round(value * 100)}%`;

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
      const findings = check.findings.map((finding) => (typeof finding === "string" ? finding : finding.pattern));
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
/** Whether a loaded video is 9:16 or taller, the shape Meta covers with its Reel controls. */
type OnShape = (vertical: boolean) => void;

const SafeZones = () => (
  <div className="marketing-safe-zones" aria-hidden="true">
    <span data-zone="top">
      <span>Top bar</span>
    </span>
    <span data-zone="bottom">
      <span>Caption and buttons</span>
    </span>
    <span data-zone="side">
      <span>Like · Comment · Share</span>
    </span>
  </div>
);

function Reel({
  url,
  label,
  safeZones,
  onShape,
}: {
  url: string;
  label: string;
  safeZones: boolean;
  onShape: OnShape;
}) {
  return (
    <div className="marketing-video">
      <video
        src={url}
        controls
        playsInline
        preload="metadata"
        aria-label={label}
        onLoadedMetadata={({ currentTarget: { videoWidth, videoHeight } }) =>
          onShape(videoWidth > 0 && videoHeight / videoWidth >= 1.7)
        }
      >
        {/* The Engine stores no caption file for post media, so the track is empty. */}
        <track kind="captions" />
      </video>
      {safeZones && <SafeZones />}
    </div>
  );
}

function Slide({
  post,
  media,
  label,
  safeZones,
  onShape,
  onAnnotate,
}: {
  post: QueuePost;
  media: Media;
  label: string;
  safeZones: boolean;
  onShape: OnShape;
  onAnnotate: (() => void) | undefined;
}) {
  const url = mediaUrl(media.document_id);
  if (isVideo(media))
    return (
      <div className="marketing-slide" aria-live="polite">
        <Reel url={url} label={label} safeZones={safeZones} onShape={onShape} />
      </div>
    );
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
    </div>
  );
}

function Slides({
  post,
  index,
  setIndex,
  safeZones,
  onShape,
  onAnnotate,
  tools,
  children,
}: {
  post: QueuePost;
  index: number;
  setIndex: (index: number) => void;
  safeZones: boolean;
  onShape: OnShape;
  onAnnotate: (() => void) | undefined;
  tools?: ReactNode;
  children?: ReactNode;
}) {
  const total = post.media.length;
  const current = post.media[index];
  const step = (by: number) => setIndex((index + by + total) % total);
  const label = total === 1 ? "Slide 1" : `Slide ${index + 1} of ${total}`;
  const slide = current && (
    <Slide
      key={current.position}
      post={post}
      media={current}
      label={label}
      safeZones={safeZones}
      onShape={onShape}
      onAnnotate={onAnnotate}
    />
  );
  if (!current || total === 1) {
    return (
      <>
        {tools && (
          <div className="marketing-preview-bar">
            <div className="marketing-actions">{tools}</div>
          </div>
        )}
        {children}
        {slide}
      </>
    );
  }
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
      <div className="marketing-preview-bar">
        {tools && <div className="marketing-actions">{tools}</div>}
        <div className="marketing-slider">
          <button
            className="v2-btn v2-btn--quiet v2-btn--icon"
            type="button"
            aria-label="Previous slide"
            onClick={() => step(-1)}
          >
            {glyph("m15 18-6-6 6-6")}
          </button>
          <span className="marketing-slide-count">{label}</span>
          <button
            className="v2-btn v2-btn--quiet v2-btn--icon"
            type="button"
            aria-label="Next slide"
            onClick={() => step(1)}
          >
            {glyph("m9 18 6-6-6-6")}
          </button>
        </div>
      </div>
      {children}
      {slide}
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
                <span className="marketing-muted">{mediaTag(item)}</span>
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

function Quality({ post }: { post: QueuePost }) {
  const all = checks(post);
  const flagged = all.filter(({ badge }) => badge.tone === "warn").length;
  return (
    <section className="marketing-section" aria-label="Quality">
      <details className="marketing-quality">
        <summary>
          <h3>Quality</h3>
          <BadgeView
            badge={
              flagged
                ? { tone: "warn", label: `${flagged} ${flagged === 1 ? "check" : "checks"} flagged` }
                : { tone: "ok", label: "All checks passed" }
            }
          />
        </summary>
        <ul className="marketing-checks">
          {all.map(({ badge, facts, findings }) => (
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
    </section>
  );
}

function Angle({ idea }: { idea: NonNullable<QueuePost["idea"]> }) {
  return (
    <section className="marketing-section" aria-label="Why this angle">
      <h3>Angle</h3>
      <dl className="v2-pane-facts marketing-facts">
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
  );
}

export type Draft = { baseVersion: number; body: string };
/** What a pane action asks of the queue after it saves: the toast's words and, when the Engine can reverse it, how. */
export type Outcome = { message: string; undo?: () => Promise<boolean> };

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
  focusOnOpen,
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
  focusOnOpen: boolean;
  onAdvance: (latest: MarketingQueue, outcome: Outcome) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"cancel" | "schedule" | null>(null);
  const [reason, setReason] = useState("");
  const [time, setTime] = useState(() => scheduleInput(post.scheduled_at));
  const [index, setIndex] = useState(0);
  const [preview, setPreview] = useState<"full" | "feed">("full");
  const [safeZones, setSafeZones] = useState(false);
  const [vertical, setVertical] = useState(false);
  const [annotationPosition, setAnnotationPosition] = useState<number | null>(null);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [captionClamped, setCaptionClamped] = useState(false);
  const captionRef = useRef<HTMLElement>(null);
  const root = useRef<HTMLElement>(null);
  const open = mine && post.can_review && (post.status === "drafted" || post.status === "scheduled");
  const editing = open ? draft : null;
  const revisions = openRevisions(post);
  const qualityFlagged = isQualityFlagged(post);
  const blocked = qualityFlagged
    ? refusals.quality_flagged
    : revisions.length
      ? refusals.visual_revision_open
      : post.paused_at
        ? refusals.post_paused
        : undefined;
  const slideIndex = Math.max(0, Math.min(index, post.media.length - 1));
  const slide = post.media[slideIndex];
  const image = slide && isImage(slide) ? slide : undefined;
  const reel = Boolean(slide && isVideo(slide) && vertical);
  // Each video reports its own shape once it loads, so another slide never inherits the last one's.
  const showSlide = (next: number) => {
    if (next !== slideIndex) {
      setVertical(false);
      setSafeZones(false);
    }
    setIndex(next);
  };
  const annotatedImage = post.media.find(({ position }) => position === annotationPosition);
  const annotatedRevision = revisions.find(({ position }) => position === annotationPosition);
  const reasonLine = statusReason(post);
  const path = (action: string) => `/api/engine/marketing/posts/${encodeURIComponent(post.id)}/${action}`;

  // A saved approval is withdrawn by saving the same words as a new, unapproved version.
  const withdraw = (version: number, body: string) => async () => {
    const result = await api.save(path("text"), { base_version: version, body });
    await api.reloadQueue();
    return result.ok;
  };

  const run = async (action: string, body: object | undefined, done: string, advance?: (data: unknown) => Outcome) => {
    setBusy(true);
    setNotice("");
    const result = body ? await api.save(path(action), body) : await api.remove(path(action));
    if (result.ok) {
      if (action === "text") setDraft(null);
      if (action === "cancellation" || action === "schedule") setPanel(null);
      if (action.startsWith("visual-revision")) setAnnotationPosition(null);
      const latest = await api.reloadQueue();
      if (advance && latest) onAdvance(latest, advance(result.data));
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
  const savedVersion = (data: unknown, fallback: number) =>
    typeof data === "object" && data && "text_version" in data && typeof data.text_version === "number"
      ? data.text_version
      : fallback;

  const canApprove = Boolean(open && post.text && (post.status === "drafted" || !post.approved_latest));
  const approve = () => {
    const text = post.text;
    if (!canApprove || !text || blocked || editing || busy) return;
    void run("approval", { text_version: text.version }, "Approved.", (data) => ({
      message: "Approved.",
      undo: withdraw(savedVersion(data, text.version), text.body),
    }));
  };
  const saveAndApprove = (edit: Draft) =>
    void run("text", { base_version: edit.baseVersion, body: edit.body, approve: true }, "Approved.", (data) => ({
      message: "Saved and approved.",
      undo: withdraw(savedVersion(data, edit.baseVersion + 1), edit.body),
    }));
  const skip = () => {
    if (!open || busy) return;
    if (post.paused_at) {
      void run("pause", { paused: false }, "Post resumed.");
      return;
    }
    void run("pause", { paused: true }, "Skipped this week.", () => ({
      message: "Skipped this week.",
      undo: async () => {
        const result = await api.save(path("pause"), { paused: false });
        await api.reloadQueue();
        return result.ok;
      },
    }));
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
    if (
      annotationPosition !== null ||
      event.defaultPrevented ||
      (event.target instanceof Element && event.target.closest("#docCompanion"))
    )
      return;
    if (event.key === "Escape") {
      if (!busy) onClose();
      return;
    }
    switch (queueShortcut(event)) {
      case "a":
        approve();
        break;
      case "p":
        skip();
        break;
    }
  });
  useEffect(() => {
    if (focusOnOpen) root.current?.focus();
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [focusOnOpen]);

  const idea = post.idea;
  const platform = platformLabels[post.platform] ?? words(post.platform);
  const docLabel = `${platform} · ${post.account_handle}`;
  const caption = post.text?.body;
  const question = caption
    ? `Review this ${platform} caption against our approved voice. Flag unsupported claims and suggest a tighter version.\n\n${caption}`
    : `Help me draft a caption for ${platform}. Ask me about the topic and audience first.`;
  useEffect(
    () =>
      setDocFocus({
        key: `post:${post.id}`,
        label: docLabel,
        href: "/doc-chats",
        suggestions: [{ label: caption ? "Review this caption" : "Draft a caption", question }],
      }),
    [post.id, docLabel, caption, question],
  );
  const feed = preview === "feed" && !editing;
  const fold = feed ? feedFold(post.platform, post.text?.body ?? "") : null;
  const captionBody = post.text?.body ?? "";
  const voice = open ? humanVoiceFindings(editing?.body ?? captionBody, "Caption") : [];
  const voiceCues = voice.length > 0 && (
    <aside id="marketing-writing-cues" aria-label="Wording suggestions">
      <strong>Wording suggestions</strong>
      <ul>
        {voice.map(({ reason, excerpt, cue }) => (
          <li key={JSON.stringify([reason, excerpt])}>
            “{excerpt}” {cue}
          </li>
        ))}
      </ul>
    </aside>
  );
  const showingCaption = editing === null && fold === null;
  useLayoutEffect(() => {
    const node = captionRef.current;
    if (!showingCaption || !node || captionOpen) return;
    const measure = () => setCaptionClamped(captionBody.length > 0 && node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [captionOpen, showingCaption, captionBody]);
  const reshow = feed && post.platform === "instagram" && post.format === "photo_set" && post.media.length >= 2;
  const length = editing ? Array.from(editing.body).length : 0;
  const overLimit = post.platform === "x" && length > 280;
  const feedback = notice && annotationPosition === null && (
    <p className="marketing-feedback" role="status">
      {notice}
    </p>
  );
  const tools =
    hasFeedFold(post.platform) || reel ? (
      <>
        {hasFeedFold(post.platform) && (
          <fieldset className="v2-segmented" aria-label="Preview">
            {(["full", "feed"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className="v2-segment"
                aria-pressed={preview === value}
                onClick={() => setPreview(value)}
              >
                {value === "full" ? "Full" : "Feed"}
              </button>
            ))}
          </fieldset>
        )}
        {reel && (
          <button className="v2-btn" type="button" aria-pressed={safeZones} onClick={() => setSafeZones(!safeZones)}>
            Safe zones
          </button>
        )}
      </>
    ) : null;

  const shortDesktop = useMedia("(min-width: 1024px) and (max-height: 760px)");
  const pinQuality = shortDesktop && open;
  const details = (
    <>
      <p className="v2-pane-eyebrow">
        {qualityFlagged ? "Being rewritten" : `${centralDay(post.scheduled_at)} · ${centralTime(post.scheduled_at)}`}
      </p>
      <h2 className="v2-pane-title">
        {platform} · {post.account_handle}
        {allPartners && <span className="marketing-owner">{post.owner.name}</span>}
      </h2>
      <div className="marketing-pane-status">
        <BadgeView badge={statusBadge(post)} />
        {reasonLine && <span>{reasonLine}</span>}
        {!reasonLine && qualityFlagged && <span>{rewritingNotice(post)}</span>}
      </div>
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
                    className="v2-btn v2-btn--secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      showSlide(slot);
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
          setIndex={showSlide}
          safeZones={reel && safeZones}
          onShape={setVertical}
          onAnnotate={open && image && !busy ? () => annotate(image.position) : undefined}
          tools={tools}
        >
          {reshow && (
            <div className="marketing-actions">
              <span className="v2-tag" data-status="info">
                Reshow opens on slide 2
              </span>
              <button className="v2-btn" type="button" onClick={() => showSlide(1)}>
                Show slide 2
              </button>
            </div>
          )}
        </Slides>
        {editing ? (
          <form
            id="marketing-editor"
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
              className="v2-field"
              aria-describedby={
                voice.length ? "marketing-caption-count marketing-writing-cues" : "marketing-caption-count"
              }
              aria-invalid={overLimit || undefined}
              rows={8}
              value={editing.body}
              disabled={busy}
              onChange={(event) => setDraft({ ...editing, body: event.target.value })}
            />
            {voiceCues}
            <Changes before={post.text?.body ?? ""} after={editing.body} />
          </form>
        ) : (
          <>
            <section
              ref={captionRef}
              id="marketing-caption-text"
              className={captionOpen ? "marketing-caption is-open" : "marketing-caption"}
              aria-label="Caption"
            >
              {fold?.shown ?? post.text?.body ?? "No text yet."}
              {fold && <span className="marketing-fold-more">… more</span>}
            </section>
            {voiceCues}
            {fold && (
              <p className="marketing-muted">
                {platform} folds at {fold.limit} characters · {fold.hidden} hidden
              </p>
            )}
          </>
        )}
        {((!editing && !fold && (captionOpen || captionClamped)) || (open && image && !editing)) && (
          <div className="marketing-preview-actions">
            {!editing && !fold && (captionOpen || captionClamped) && (
              <button
                className="v2-btn v2-btn--quiet"
                type="button"
                aria-expanded={captionOpen}
                aria-controls="marketing-caption-text"
                onClick={() => setCaptionOpen(!captionOpen)}
              >
                {captionOpen ? "Show less" : "Show more"}
              </button>
            )}
            {open && image && !editing && (
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy}
                onClick={() => annotate(image.position)}
              >
                Annotate image
              </button>
            )}
          </div>
        )}
      </section>
      {!pinQuality && <Quality post={post} />}
      {!post.can_review && <p className="marketing-muted">Read only. Owned by {post.owner.name}.</p>}
      {open && blocked && (
        <p className="marketing-muted" id="marketing-approval-block">
          {blocked}
        </p>
      )}
      {(post.status === "drafted" || (post.status === "scheduled" && !post.approved_latest)) && !blocked && (
        <p className="marketing-muted">{publishUnlessObjected(post)}</p>
      )}
      {idea && <Angle idea={idea} />}
      <section className="marketing-section" aria-label="Schedule">
        <h3>Schedule</h3>
        <dl className="v2-pane-facts marketing-facts">
          {qualityFlagged ? (
            <>
              <dt>Status</dt>
              <dd>{rewritingNotice(post)}</dd>
            </>
          ) : (
            <>
              <dt>{post.status === "published" ? "Posted" : "Posts"}</dt>
              <dd>
                {centralDay(post.status === "published" ? (post.published_at ?? post.scheduled_at) : post.scheduled_at)}{" "}
                at{" "}
                {centralTime(
                  post.status === "published" ? (post.published_at ?? post.scheduled_at) : post.scheduled_at,
                )}{" "}
                Central
              </dd>
            </>
          )}
          <dt>Format</dt>
          <dd>
            {words(post.format)}
            {post.template ? ` · ${post.template.name}` : ""}
          </dd>
        </dl>
        {open && (
          <div className="marketing-actions">
            <button
              className="v2-btn v2-btn--quiet"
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
              className="v2-btn v2-btn--quiet"
              type="button"
              disabled={busy}
              aria-expanded={panel === "cancel"}
              onClick={() => setPanel(panel === "cancel" ? null : "cancel")}
            >
              Cancel post
            </button>
          </div>
        )}
        {open && panel === "schedule" && (
          <form
            className="marketing-editor"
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
                <button
                  key={label}
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => schedule(at)}
                >
                  {label}
                </button>
              ))}
            </fieldset>
            <label htmlFor="marketing-schedule-time">Publish time (Central)</label>
            <div className="marketing-actions">
              <input
                id="marketing-schedule-time"
                className="v2-field"
                type="datetime-local"
                required
                value={time}
                disabled={busy}
                onChange={(event) => setTime(event.currentTarget.value)}
              />
              <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy}>
                Save time
              </button>
            </div>
          </form>
        )}
        {open && panel === "cancel" && (
          <form
            className="marketing-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void run("cancellation", { reason: reason.trim() }, "Post cancelled.");
            }}
          >
            <label htmlFor="marketing-cancel-reason">Reason</label>
            <input
              id="marketing-cancel-reason"
              className="v2-field"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="marketing-actions">
              <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy || !reason.trim()}>
                Confirm cancel
              </button>
            </div>
          </form>
        )}
      </section>
    </>
  );

  return (
    <article className="v2-pane marketing-detail" aria-label="Post detail" ref={root} tabIndex={-1}>
      <header className="v2-pane-band">
        <button
          type="button"
          className="v2-btn v2-btn--quiet"
          onClick={() => openDoc("/doc-chats", { question, label: docLabel })}
        >
          Ask Doc
        </button>
        <button className="v2-btn v2-btn--quiet v2-btn--icon" type="button" aria-label="Close" onClick={onClose}>
          <svg className="v2-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="v2-pane-body">{details}</div>
      {pinQuality && <Quality post={post} />}
      {open && (
        <footer className="v2-pane-actions">
          {feedback}
          {editing ? (
            // Keyed apart so the Edit click never lands on the Save draft submit button that replaces it.
            <Fragment key="editing">
              <button
                className="v2-btn v2-btn--primary"
                type="button"
                disabled={busy || Boolean(blocked) || !editing.body.trim() || overLimit}
                aria-describedby={blocked ? "marketing-approval-block" : undefined}
                onClick={() => saveAndApprove(editing)}
              >
                Save &amp; Approve
              </button>
              <button
                className="v2-btn v2-btn--secondary"
                type="submit"
                form="marketing-editor"
                disabled={busy || !editing.body.trim()}
              >
                Save draft
              </button>
              <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={() => setDraft(null)}>
                Discard edits
              </button>
            </Fragment>
          ) : (
            <Fragment key="reading">
              {canApprove && (
                <button
                  className="v2-btn v2-btn--primary"
                  type="button"
                  disabled={busy || Boolean(blocked)}
                  aria-describedby={blocked ? "marketing-approval-block" : undefined}
                  aria-keyshortcuts="A"
                  onClick={approve}
                >
                  Approve
                </button>
              )}
              {post.text && (
                <button
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setNotice("");
                    if (post.text) setDraft({ baseVersion: post.text.version, body: post.text.body });
                  }}
                >
                  Edit
                </button>
              )}
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy}
                aria-keyshortcuts="P"
                onClick={skip}
              >
                {post.paused_at ? "Resume" : "Skip this week"}
              </button>
            </Fragment>
          )}
        </footer>
      )}
      {!open && notice && <footer className="v2-pane-actions">{feedback}</footer>}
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
              () => ({ message: "Image revision requested." }),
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

/** Shows what an action did, with Undo when the Engine can reverse it. */
export function announce({ message, undo }: Outcome, onUndone: () => void) {
  if (!undo) {
    toast(message);
    return;
  }
  toast(message, () => {
    void undo().then((ok) => {
      if (ok) onUndone();
      else toast("Too late to undo. The review window has closed.");
    });
  });
}
