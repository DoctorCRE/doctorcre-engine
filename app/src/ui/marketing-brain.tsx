import { useState } from "react";
import { knowledgeDate } from "./knowledge-values.tsx";
import type { Api, MarketingBrain, Read, Week } from "./marketing.tsx";

type Lesson = Week["lessons"]["revisions"][number];
type Item = MarketingBrain["knowledge"][number];

const sharedSections = [
  { topic: "marketing_claims", label: "Claims we can make" },
  { topic: "marketing_playbook", label: "Playbook" },
  { topic: "marketing_visuals", label: "Visual rules" },
] as const;

function Lessons({ lessons, api, canDecide }: { lessons: Lesson[]; api: Api; canDecide: boolean }) {
  const [decided, setDecided] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const decide = async (lesson: Lesson, decision: "approve" | "decline") => {
    const key = `${lesson.item_id}:${lesson.version}`;
    setBusy(key);
    // An approved lesson feeds drafting from its effective day, so approval starts it today.
    const dates = decision === "approve" ? { effective_on: api.today, last_checked_on: api.today } : {};
    const result = await api.save(
      `/api/engine/knowledge/${encodeURIComponent(lesson.item_id)}/${lesson.version}/decision`,
      { decision, ...dates },
    );
    setBusy("");
    setDecided({
      ...decided,
      [key]: result.ok
        ? decision === "approve"
          ? "Approved."
          : "Declined."
        : result.error === "version_conflict"
          ? "Someone already decided this lesson."
          : "Not saved. Try again.",
    });
    if (result.ok || result.error === "version_conflict") api.reloadWeek();
  };
  if (!lessons.length) return <p className="marketing-muted">No proposed lessons.</p>;
  return (
    <ul className="marketing-lessons">
      {lessons.map((lesson) => {
        const key = `${lesson.item_id}:${lesson.version}`;
        return (
          <li key={key} aria-label={lesson.title}>
            <p className="marketing-row-title">
              {lesson.title}
              <span className="marketing-muted"> · {lesson.private_to_user_id ? "Your voice" : "Shared"}</span>
            </p>
            {lesson.notes && <p className="marketing-row-text">{lesson.notes}</p>}
            {decided[key] ? (
              <p className="marketing-feedback" role="status">
                {decided[key]}
              </p>
            ) : (
              canDecide && (
                <div className="marketing-actions">
                  <button
                    className="btn"
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(lesson, "approve")}
                  >
                    Approve
                  </button>
                  <button
                    className="btn btn-quiet"
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(lesson, "decline")}
                  >
                    Decline
                  </button>
                </div>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Items({ items, empty }: { items: Item[]; empty: string }) {
  if (!items.length) return <p className="marketing-muted">{empty}</p>;
  return (
    <ul className="marketing-rows">
      {items.map((item) => (
        <li key={item.item_id} aria-label={item.title}>
          <span className="marketing-row-title">{item.title}</span>
          {item.notes && <span className="marketing-row-text">{item.notes}</span>}
          <span className="marketing-muted">
            Since {knowledgeDate(item.effective_on)} ·{" "}
            <a href={`/knowledge?item=${encodeURIComponent(item.item_id)}&version=${item.version}`}>
              Open in Knowledge
            </a>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Brain({
  brain,
  brief,
  mine,
  api,
  reload,
}: {
  brain: Read<MarketingBrain>;
  brief: Read<Week>;
  mine: Read<boolean>;
  api: Api;
  reload: () => void;
}) {
  if (brain.state === "loading" || brief.state === "loading" || mine.state === "loading")
    return <p role="status">Reading the brain…</p>;
  if (brain.state === "failed" || brief.state === "failed" || mine.state === "failed")
    return (
      <p role="status">
        The brain is unavailable.{" "}
        <button className="btn" type="button" onClick={reload}>
          Try again
        </button>
      </p>
    );
  const { knowledge } = brain.data;
  const proposed = brief.data.lessons.revisions.filter((lesson) => lesson.status === "proposed");
  return (
    <div className="marketing-scorecard">
      {sharedSections.map(({ topic, label }) => (
        <section key={topic} aria-label={label}>
          <h2>{label}</h2>
          <Items
            items={knowledge.filter((item) => item.topic === topic && !item.is_private)}
            empty="Nothing approved yet."
          />
        </section>
      ))}
      <section aria-label="Your voice">
        <h2>Your voice</h2>
        {mine.data ? (
          <Items
            items={knowledge.filter((item) => item.topic === "marketing_voice")}
            empty="No voice guide approved yet."
          />
        ) : (
          <p className="marketing-muted">Each partner's voice guide is private.</p>
        )}
      </section>
      <section aria-label="Proposed lessons">
        <h2>Proposed lessons</h2>
        <Lessons lessons={proposed} api={api} canDecide={mine.data} />
      </section>
    </div>
  );
}
