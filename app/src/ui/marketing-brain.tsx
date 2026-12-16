import { useState } from "react";
import { z } from "zod";
import { day7Evidence, performanceLessonMessages } from "../../../shared/marketing-performance.ts";
import { fetchRead } from "../../js/live-client.js";
import { knowledgeDate } from "./knowledge-values.tsx";
import type { Api, MarketingBrain, Read, Week } from "./marketing.tsx";
import { adsSchema, matchesAdFilter } from "./marketing-ads-model.ts";
import { firstWaiting, isHeld, openRevisions, postFocus } from "./marketing-calendar-model.ts";
import { BadgeView } from "./marketing-review.tsx";

type Item = MarketingBrain["knowledge"][number];
type Pending = MarketingBrain["pending"][number];
type Revision = Item | Pending;
type Fields = { title: string; notes: string };
type Editor = Fields & ({ mode: "add"; topic: Item["topic"] } | { mode: "edit"; item: Revision });
type Decision = "approve" | "decline" | "retire";

const brainPath = "/api/engine/marketing/brain";
const sections = {
  marketing_claims: "Claims we can make",
  marketing_playbook: "Playbook",
  marketing_visuals: "Visual rules",
  marketing_voice: "Your voice",
} satisfies Record<Item["topic"], string>;
const sectionTopics = Object.keys(sections).filter((topic): topic is Item["topic"] => Object.hasOwn(sections, topic));
const tags = { ...sections, marketing_claims: "Claims", marketing_learning: "Lesson" };
const revisionKey = ({ item_id, version }: Revision) => `${item_id}:${version}`;
const itemPath = ({ item_id }: Revision) => `${brainPath}/${encodeURIComponent(item_id)}`;

const text = z.string();
const nullableText = text.nullable();
export async function readJson<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal) {
  const response = await fetchRead(path, { headers: { accept: "application/json" }, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  const parsed = schema.safeParse(await response.json(), { jitless: true });
  if (!parsed.success) throw new Error(`${path} shape`);
  return parsed.data;
}

const coordinate = z.number().min(0).max(1);
const dimension = z.number().positive().max(1);
const point = z.object({ x: coordinate, y: coordinate });
const markup = { id: text.min(1).max(64), comment: text.trim().min(1).max(1000) };
export const visualAnnotationSchema = z.discriminatedUnion("kind", [
  point.extend({ ...markup, kind: z.literal("pin") }),
  point.extend({ ...markup, kind: z.literal("box"), width: dimension, height: dimension }),
  z.object({ ...markup, kind: z.literal("path"), points: z.array(point).min(2).max(200) }),
]);
const visualRevision = z.object({
  id: text,
  position: z.int().min(1).max(20),
  document_id: text,
  note: nullableText,
  annotations: z.array(visualAnnotationSchema).max(30),
  requested_at: text,
});
export const visualRevisionSchema = z.discriminatedUnion("status", [
  visualRevision.extend({ status: z.literal("open"), replaced_document_id: z.null(), resolved_at: z.null() }),
  visualRevision.extend({ status: z.literal("resolved"), replaced_document_id: nullableText, resolved_at: text }),
]);
export const reviewPost = z.object({
  id: text,
  scheduled_at: text,
  status: z.enum(["drafted", "scheduled", "publishing", "published", "failed", "cancelled"]),
  can_review: z.boolean(),
  paused_at: nullableText.default(null),
  approved_latest: z.boolean().default(false),
  visual_revisions: z.array(visualRevisionSchema).default([]),
});
export const brainRuleTopic = z.enum([
  "marketing_claims",
  "marketing_playbook",
  "marketing_visuals",
  "marketing_voice",
]);
export const brainRevision = z.object({
  item_id: text,
  version: z.number(),
  title: text,
  notes: nullableText,
  is_private: z.boolean(),
});
export const weeklyLessons = z.object({
  lessons: z.object({
    revisions: z.array(
      z.object({
        item_id: text,
        version: z.number(),
        title: text,
        notes: nullableText,
        status: text,
        private_to_user_id: nullableText,
      }),
    ),
  }),
});
export const pendingGuidance = z.object({
  pending: z
    .array(
      brainRevision.extend({
        topic: z.enum([...brainRuleTopic.options, "marketing_learning"]),
        status: z.enum(["draft", "proposed"]),
        kind: text,
      }),
    )
    .default([]),
});

export const marketingReviews = {
  async Posts(week: string, signal: AbortSignal) {
    const { posts } = await readJson(
      "/api/engine/marketing/queue?week=" + week,
      z.object({ posts: z.array(reviewPost) }),
      signal,
    );
    const mine = posts.filter((post) => post.can_review && postFocus(post) === "review");
    const next = firstWaiting(mine);
    const reason =
      !next && mine.some(isHeld)
        ? mine.some((post) => openRevisions(post).length)
          ? "Image revision pending"
          : "Paused"
        : null;
    return { count: mine.length, href: next ? "/marketing?post=" + encodeURIComponent(next.id) : "/marketing", reason };
  },
  async Guidance(week: string, signal: AbortSignal) {
    const [brain, brief] = await Promise.all([
      readJson(brainPath + "?week=" + week, pendingGuidance, signal),
      readJson("/api/engine/marketing/week?week=" + week, weeklyLessons, signal),
    ]);
    return { count: pendingRevisions(brain, brief, true).length, href: "/marketing?tab=brain" };
  },
  async Ads(_week: string, signal: AbortSignal) {
    const { ads, can_approve } = await readJson(
      "/api/engine/marketing/ads",
      adsSchema
        .pick({ can_approve: true })
        .extend({ ads: z.array(adsSchema.shape.ads.element.pick({ status: true })) }),
      signal,
    );
    return {
      count: ads.filter((ad) => matchesAdFilter(ad, "approval", can_approve)).length,
      href: "/marketing?tab=ads",
    };
  },
};

function pendingRevisions(brain: Pick<MarketingBrain, "pending">, brief: Pick<Week, "lessons">, mine: boolean) {
  const pending = new Map(brain.pending.map((item) => [revisionKey(item), item]));
  for (const lesson of brief.lessons.revisions) {
    if (lesson.status !== "proposed") continue;
    const item: Pending = {
      item_id: lesson.item_id,
      version: lesson.version,
      title: lesson.title,
      notes: lesson.notes,
      is_private: lesson.private_to_user_id !== null,
      topic: lesson.private_to_user_id ? "marketing_voice" : "marketing_learning",
      status: "proposed",
      kind: "lesson",
    };
    if (!pending.has(revisionKey(item))) pending.set(revisionKey(item), item);
  }
  return [...pending.values()].filter((item) => mine || !item.is_private);
}

function RuleForm({
  editor,
  busy,
  feedback,
  change,
  save,
  cancel,
}: {
  editor: Editor;
  busy: boolean;
  feedback: string;
  change: (editor: Editor) => void;
  save: () => Promise<void>;
  cancel: () => void;
}) {
  return (
    <form
      className="marketing-editor marketing-brain-form"
      aria-label={editor.mode === "add" ? "Add rule" : "Edit rule"}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {editor.mode === "add" && (
        <label>
          Section
          <select
            value={editor.topic}
            disabled={busy}
            onChange={(event) => {
              const topic = sectionTopics.find((topic) => topic === event.currentTarget.value);
              if (topic) change({ ...editor, topic });
            }}
          >
            {sectionTopics.map((topic) => (
              <option key={topic} value={topic}>
                {sections[topic]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Title
        <input
          required
          value={editor.title}
          disabled={busy}
          onChange={(event) => change({ ...editor, title: event.currentTarget.value })}
        />
      </label>
      <label>
        Rule text
        <textarea
          required
          rows={4}
          value={editor.notes}
          disabled={busy}
          onChange={(event) => change({ ...editor, notes: event.currentTarget.value })}
        />
      </label>
      {feedback && (
        <p className="marketing-feedback" role="status">
          {feedback}
        </p>
      )}
      <div className="marketing-actions">
        <button
          className="v2-btn v2-btn--secondary"
          type="submit"
          disabled={busy || !editor.title.trim() || !editor.notes.trim()}
        >
          {editor.mode === "add" ? "Save rule" : "Save"}
        </button>
        <button className="v2-btn v2-btn--quiet" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function LessonNotes({ notes }: { notes: string }) {
  const [proposal, evidence] = notes.split(`\n\n${day7Evidence}\n`);
  if (!evidence) return <span className="marketing-row-text">{notes}</span>;
  return (
    <>
      <span className="marketing-row-text">{proposal}</span>
      <details>
        <summary style={{ minBlockSize: 44, alignContent: "center", cursor: "pointer" }}>{day7Evidence}</summary>
        <span className="marketing-row-text">{evidence}</span>
      </details>
    </>
  );
}

function BrainPanel({ brain, brief, mine, api }: { brain: MarketingBrain; brief: Week; mine: boolean; api: Api }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [formFeedback, setFormFeedback] = useState("");
  const pending = pendingRevisions(brain, brief, mine);
  const reload = () => Promise.all([api.reloadBrain(), api.reloadWeek()]);
  const checkResults = async () => {
    setBusy(true);
    setFeedback("");
    const saved = await api.save(`${brainPath}/performance-lessons`, { week: brain.week_start });
    const result = saved.ok && saved.data;
    const status = result && typeof result === "object" && "result" in result ? result.result : undefined;
    const message = Object.entries(performanceLessonMessages).find(([value]) => value === status)?.[1];
    if (status === "proposed" || status === "already_checked") await reload();
    setFeedback(message ?? "Could not check results. Try again.");
    setBusy(false);
  };
  const openEditor = (editor: Editor) => {
    setFeedback("");
    setFormFeedback("");
    setEditor(editor);
  };
  const save = async () => {
    if (!editor) return;
    setBusy(true);
    setFormFeedback("");
    const { title, notes } = editor;
    const result =
      editor.mode === "add"
        ? await api.save(`${brainPath}/rules`, { topic: editor.topic, title, notes })
        : await api.save(`${itemPath(editor.item)}/edit`, { base_version: editor.item.version, title, notes });
    if (result.ok) {
      setEditor(null);
      setFeedback(editor.mode === "add" ? "Rule added." : "Changes saved.");
      await reload();
    } else if (result.error === "version_conflict" && editor.mode === "edit") {
      const [latest, latestWeek] = await reload();
      const revisions = latest ? [...latest.knowledge, ...pendingRevisions(latest, latestWeek ?? brief, true)] : [];
      const replacement = revisions
        .filter((item) => item.item_id === editor.item.item_id && item.version > editor.item.version)
        .sort((a, b) => b.version - a.version)[0];
      if (replacement) setEditor({ ...editor, item: replacement });
      setFormFeedback(
        replacement
          ? "The rule changed. Your text is still here. Save again to apply it to the latest version."
          : "This revision changed or is no longer available. Your text is still here.",
      );
    } else {
      setFormFeedback(
        result.error === "revision_read_only"
          ? "Generated lessons can be approved or declined. To change the guidance, add a rule."
          : result.error === "hidden_rows"
            ? "This rule has sources outside your access. Ask the partner who added them to edit it."
            : "Could not save. Try again.",
      );
    }
    setBusy(false);
  };
  const decide = async (items: Revision[], decision: Decision) => {
    setBusy(true);
    setFeedback("");
    let saved = 0;
    let error = "";
    // eslint-disable-next-line no-restricted-syntax -- Only one save per selected revision, in sequence to avoid competing scope locks.
    for (const item of items) {
      const result = await api.save(`${itemPath(item)}/${item.version}/decision`, { decision });
      if (result.ok) saved++;
      else error = result.error;
    }
    const completed = { approve: "Approved", decline: "Declined", retire: "Retired" }[decision];
    if (saved === items.length) setFeedback(items.length === 1 ? `${completed}.` : `Approved ${saved} items.`);
    else if (items.length > 1)
      setFeedback(`Approved ${saved} of ${items.length} items. Review anything still waiting.`);
    else if (error === "version_conflict") setFeedback("This revision changed. Review the latest version.");
    else if (error === "revision_read_only") setFeedback("Generated lessons stay in the revision history.");
    else setFeedback("Could not save. Try again.");
    await reload();
    setBusy(false);
  };

  const form = mine && editor && (
    <RuleForm
      editor={editor}
      busy={busy}
      feedback={formFeedback}
      change={setEditor}
      save={save}
      cancel={() => setEditor(null)}
    />
  );
  const editing = mine && editor?.mode === "edit" ? editor.item : null;
  const isEditing = (item: Revision) => editing && revisionKey(editing) === revisionKey(item);
  const list = (items: Revision[], empty: string) =>
    items.length ? (
      <ul className="marketing-rows">
        {items.map((item) => {
          const pending = "status" in item;
          const editable = item.kind !== "lesson";
          return (
            <li key={revisionKey(item)} aria-label={item.title}>
              <span className="marketing-row-title">{item.title}</span>
              {pending ? (
                <div className="marketing-badges">
                  <span className="marketing-muted">{tags[item.topic]}</span>
                  <BadgeView
                    badge={
                      item.status === "draft" ? { tone: "info", label: "Draft" } : { tone: "warn", label: "Proposed" }
                    }
                  />
                </div>
              ) : (
                <span className="marketing-muted">Since {knowledgeDate(item.effective_on)}</span>
              )}
              {item.notes &&
                (item.kind === "lesson" ? (
                  <LessonNotes notes={item.notes} />
                ) : (
                  <span className="marketing-row-text">{item.notes}</span>
                ))}
              {isEditing(item)
                ? form
                : mine &&
                  (pending || editable) && (
                    <div className="marketing-actions">
                      {pending && (
                        <button
                          className="v2-btn v2-btn--secondary"
                          type="button"
                          disabled={busy}
                          onClick={() => void decide([item], "approve")}
                        >
                          Approve
                        </button>
                      )}
                      {editable && (
                        <button
                          className="v2-btn v2-btn--quiet"
                          type="button"
                          disabled={busy}
                          onClick={() => openEditor({ mode: "edit", item, title: item.title, notes: item.notes ?? "" })}
                        >
                          Edit
                        </button>
                      )}
                      <button
                        className="v2-btn v2-btn--quiet"
                        type="button"
                        disabled={busy}
                        onClick={() => void decide([item], pending ? "decline" : "retire")}
                      >
                        {pending ? "Decline" : "Retire"}
                      </button>
                    </div>
                  )}
            </li>
          );
        })}
      </ul>
    ) : (
      <p className="marketing-muted">{empty}</p>
    );
  const shared = brain.knowledge.filter((item) => item.topic !== "marketing_voice" && !item.is_private);
  const voice = brain.knowledge.filter((item) => item.topic === "marketing_voice");
  return (
    <div className="marketing-brain">
      {mine && (
        <div className="marketing-toolbar marketing-brain-tools">
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={busy}
            aria-expanded={editor?.mode === "add"}
            onClick={() =>
              editor?.mode === "add"
                ? setEditor(null)
                : openEditor({
                    mode: "add",
                    topic: "marketing_claims",
                    title: "",
                    notes: "",
                  })
            }
          >
            Add rule
          </button>
          <button
            className="v2-btn v2-btn--quiet"
            type="button"
            style={{ minBlockSize: 44 }}
            disabled={busy || editor !== null}
            onClick={() => void checkResults()}
          >
            Check day-7 results
          </button>
          {feedback && (
            <p className="marketing-feedback" role="status">
              {feedback}
            </p>
          )}
        </div>
      )}
      <div className="marketing-brain-review marketing-scroll">
        {editor?.mode === "add" && form}
        {editing && ![...pending, ...shared, ...voice].some(isEditing) && form}
        <section aria-label="Needs your review">
          <div className="marketing-detail-head">
            <h2>Needs your review</h2>
            {mine && pending.length > 1 && (
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                disabled={busy || editor !== null}
                onClick={() => void decide(pending, "approve")}
              >
                Approve all ({pending.length})
              </button>
            )}
          </div>
          {list(pending, "Nothing waiting for review.")}
        </section>
      </div>
      <div className="marketing-brain-rules marketing-scroll">
        {sectionTopics.map((topic) => (
          <section key={topic} aria-label={sections[topic]}>
            <h2>{sections[topic]}</h2>
            {topic === "marketing_voice" ? (
              mine ? (
                list(voice, "No voice guide approved yet.")
              ) : (
                <p className="marketing-muted">Each partner's voice guide is private.</p>
              )
            ) : (
              list(
                shared.filter((item) => item.topic === topic),
                "Nothing approved yet.",
              )
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

export function Brain({
  brain,
  brief,
  mine,
  api,
}: {
  brain: Read<MarketingBrain>;
  brief: Read<Week>;
  mine: boolean;
  api: Api;
}) {
  if (brain.state === "loading" || brief.state === "loading")
    return (
      <p className="marketing-state" role="status">
        Reading the brain…
      </p>
    );
  if (brain.state === "failed" || brief.state === "failed")
    return (
      <p className="marketing-state" role="status">
        The brain is unavailable.{" "}
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => void Promise.all([api.reloadBrain(), api.reloadWeek()])}
        >
          Try again
        </button>
      </p>
    );
  return <BrainPanel key={String(mine)} brain={brain.data} brief={brief.data} mine={mine} api={api} />;
}
