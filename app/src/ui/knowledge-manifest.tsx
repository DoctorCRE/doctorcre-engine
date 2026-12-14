import { type ReactNode, useRef, useState } from "react";
import { z } from "zod";
import type { KnowledgeManifestRehearsal } from "../../../shared/knowledge-manifest.ts";
import { knowledgeDate, knowledgeSaveError, words } from "./knowledge-values.tsx";

const key = z.object({ item_id: z.string(), version: z.int().positive() });
const nullable = z.string().nullish();
const rehearsedUnit = z.object({
  child_key: z.string(),
  lesson_class: z.enum(["lesson", "preference", "rule"]),
  unit: z.enum(["recording", "procedure"]),
  title: z.string(),
  topic: z.string(),
  actions: z.array(z.string()),
  applies_to: z.object({ deal_kind: nullable, practice_type: nullable, phase: nullable }),
  timing: z.string().nullable(),
  exceptions: z.array(z.string()),
  citations: z.array(z.object({ locator: z.string(), observed_on: z.string().nullable() })),
  supersedes_item_ids: z.array(z.string()),
  kind: z.string(),
  notes: z.string(),
  conflicts: z.array(key.extend({ title: z.string(), kind: z.string() })),
  draft: key.nullable(),
});
const rehearsal = z.object({
  manifest_on: z.string(),
  committed: z.boolean(),
  files: z.array(
    z.union([
      z.object({
        locator: z.string(),
        outcome: z.enum(["unchanged", "new", "changed"]),
        fingerprint: z.string(),
        prior_fingerprints: z.array(z.string()),
        units: z.array(rehearsedUnit),
      }),
      z.object({
        locator: z.string(),
        outcome: z.literal("blocked"),
        reason: z.string(),
        units: z.tuple([]),
      }),
    ]),
  ),
}) satisfies z.ZodType<KnowledgeManifestRehearsal>;

type Client = {
  rehearseKnowledgeManifest: (manifest: unknown) => Promise<unknown>;
  importKnowledgeManifest: (manifest: unknown) => Promise<unknown>;
};
type Loaded = { manifest: unknown; result: KnowledgeManifestRehearsal };

type KnowledgeRehearsedUnit = KnowledgeManifestRehearsal["files"][number]["units"][number];
const classLabels = { lesson: "Lesson", preference: "Preference", rule: "Rule" } as const;
const outcomeLabels = {
  unchanged: "Unchanged and skipped",
  new: "New file",
  changed: "Changed since the last manifest",
  blocked: "Blocked until obtained legitimately",
} as const;
function checkError(error: unknown) {
  if (error instanceof SyntaxError) return "This file is not a JSON manifest.";
  if (typeof error === "object" && error && "status" in error && error.status === 400)
    return "This manifest is incomplete. Each file needs its access, and each obtained file its fingerprint and distilled advice.";
  return "The check could not finish. Try again.";
}
const revisionHref = ({ item_id, version }: { item_id: string; version: number }) =>
  `/knowledge?item=${encodeURIComponent(item_id)}&version=${version}`;

function Unit({ unit }: { unit: KnowledgeRehearsedUnit }) {
  const Actions = unit.unit === "procedure" ? "ol" : "ul";
  const applies = [unit.applies_to.deal_kind, unit.applies_to.practice_type, unit.applies_to.phase]
    .filter(Boolean)
    .map(words);
  return (
    <div>
      <div className="knowledge-coverage-line">
        <strong>{unit.title}</strong>
        <span className="v2-tag" data-status={unit.lesson_class === "rule" ? "warn" : undefined}>
          {classLabels[unit.lesson_class]} · from a {unit.unit}
        </span>
      </div>
      <Actions aria-label={unit.unit === "procedure" ? "Steps" : "Actions"}>
        {unit.actions.map((action) => (
          <li key={action}>{action}</li>
        ))}
      </Actions>
      <p>Applies to: {applies.length ? applies.join(" · ") : "all work on this topic"}</p>
      {unit.timing && <p>Timing: {unit.timing}</p>}
      {unit.exceptions.length > 0 && (
        <ul aria-label="Exceptions">
          {unit.exceptions.map((exception) => (
            <li key={exception}>Except: {exception}</li>
          ))}
        </ul>
      )}
      <ul aria-label="Sources">
        {unit.citations.map((citation) => (
          <li key={citation.locator}>
            Source: {citation.locator}
            {citation.observed_on && ` · ${knowledgeDate(citation.observed_on)}`}
          </li>
        ))}
      </ul>
      {unit.conflicts.map((conflict) => (
        <p key={conflict.item_id}>
          <span className="v2-tag" data-status="danger">
            Conflicts with approved {words(conflict.kind).toLowerCase()}
          </span>{" "}
          <a className="v2-btn v2-btn--quiet" href={revisionHref(conflict)}>
            {conflict.title} · version {conflict.version}
          </a>
        </p>
      ))}
      {unit.draft && (
        <a className="v2-btn v2-btn--secondary" href={revisionHref(unit.draft)}>
          Review draft version {unit.draft.version}
        </a>
      )}
    </div>
  );
}

function Report({ result }: { result: KnowledgeManifestRehearsal }) {
  const count = (outcome: string) => result.files.filter((file) => file.outcome === outcome).length;
  const changes = result.files.filter((file) => file.outcome !== "unchanged");
  return (
    <>
      <h2 className="knowledge-group-heading">
        Manifest dated {knowledgeDate(result.manifest_on)} · {count("new")} new · {count("changed")} changed ·{" "}
        {count("unchanged")} unchanged and skipped · {count("blocked")} unresolved
      </h2>
      {changes.map((file) => (
        <section key={file.locator} className="knowledge-coverage-block" aria-label={file.locator}>
          <h3>{file.locator}</h3>
          <span className="v2-tag" data-status={file.outcome === "new" ? undefined : "warn"}>
            {outcomeLabels[file.outcome]}
          </span>
          {"reason" in file && <p>{file.reason}</p>}
          {file.units.map((unit) => (
            <Unit key={unit.child_key} unit={unit} />
          ))}
        </section>
      ))}
    </>
  );
}

export function SourceChanges({ client }: { client: Client }) {
  const picker = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<ReactNode>("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>, failed: (error: unknown) => string) {
    setBusy(true);
    setStatus("");
    try {
      await work();
    } catch (error) {
      setStatus(failed(error));
    } finally {
      setBusy(false);
    }
  }
  const read = (value: unknown) => {
    const parsed = rehearsal.safeParse(value, { jitless: true });
    if (!parsed.success) throw new Error("Manifest check unavailable");
    return parsed.data;
  };
  const choose = (file: File | undefined) =>
    file &&
    run(async () => {
      setLoaded(null);
      const manifest: unknown = JSON.parse(await file.text());
      setLoaded({ manifest, result: read(await client.rehearseKnowledgeManifest(manifest)) });
    }, checkError);
  const save = () =>
    loaded &&
    run(async () => {
      const result = read(await client.importKnowledgeManifest(loaded.manifest));
      setLoaded({ ...loaded, result });
      const drafts = result.files.flatMap((file) => file.units).filter((unit) => unit.draft).length;
      setStatus(
        `Saved ${drafts} ${drafts === 1 ? "draft" : "drafts"}. Nothing changes until a partner approves each exact version.`,
      );
    }, knowledgeSaveError);
  const pending = loaded?.result.files.some((file) => file.units.some((unit) => !unit.draft));

  return (
    <section aria-label="Source changes">
      <h2 className="knowledge-group-heading">Source changes</h2>
      <section className="knowledge-coverage-block">
        <p>
          Load a dated manifest of the training and source files a partner authorized. Files already used are skipped;
          new advice is checked against approved rules before anything is saved, and saving makes drafts only.
        </p>
        <input
          ref={picker}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void choose(event.currentTarget.files?.[0])}
        />
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          Check a manifest
        </button>{" "}
        {pending && (
          <button type="button" className="v2-btn" disabled={busy} onClick={() => void save()}>
            Save new advice as drafts
          </button>
        )}
        <p role="status">{busy ? "Checking…" : status}</p>
      </section>
      {loaded && <Report result={loaded.result} />}
    </section>
  );
}
