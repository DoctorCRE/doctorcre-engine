import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { confirmationPath, type TextDraft } from "./doc-chat-launch.ts";
import {
  type KnowledgeCommand,
  type KnowledgeDraft,
  type KnowledgeEdits,
  type KnowledgeReceipt,
  knowledgeAmountFields,
  knowledgeDecimal,
  knowledgeDraftCommand,
  knowledgeDraftEdits,
  knowledgeEditsValidation,
  knowledgeGate,
  knowledgeRevision,
  knowledgeScope,
  knowledgeSource,
  saveRefusal,
  saveResponse,
} from "./doc-chat-schemas.ts";
import { DocRequestFailed, readDraftJson } from "./doc-email-card.tsx";
import { words } from "./knowledge-values.tsx";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

const knowledgeDraftState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("editing"), edits: knowledgeDraftEdits }),
  z.object({ state: z.literal("submitted"), command: knowledgeDraftCommand }),
  z.object({ state: z.literal("reconcile"), edits: knowledgeDraftEdits, message: z.string() }),
]);
type KnowledgeDraftState = z.infer<typeof knowledgeDraftState>;
type KnowledgeRow = Record<string, string | null | undefined>;

const knowledgeLabels: Record<string, string> = {
  locator: "Source name or link",
  gate_on: "Gates",
  supersedes_item_ids: "Predecessors",
  vendor_party_id: "Vendor ID",
  todo_key: "To-do key",
};

const knowledgeFieldLabel = (field: string) => knowledgeLabels[field] ?? words(field).replace(/\bid\b/gi, "ID");
const knowledgeErrorLabel = (path: string) =>
  path
    .split(".")
    .filter((part) => part !== "revision" && part !== "edits")
    .map((part) => (/^\d+$/.test(part) ? String(Number(part) + 1) : knowledgeFieldLabel(part)))
    .join(" · ") || knowledgeFieldLabel(path);

const knowledgeCorrections = new Map([
  ["knowledge_source_unavailable", { message: "Use sources both partners can access.", fields: ["sources"] }],
  [
    "knowledge_concept_links_unavailable",
    { message: "Remove concept links before saving.", fields: ["concept_links"] },
  ],
  [
    "lesson_supersession_unavailable",
    { message: "Remove predecessors before saving a lesson.", fields: ["supersedes_item_ids"] },
  ],
]);
const knowledgeConflicts = new Map([
  ["guidance_changed", "The guidance for this task changed. Ask Doc for a fresh proposal."],
  ["already_confirmed", "This draft was already confirmed. Reload the chat to see the saved revision."],
  ["version_conflict", "Knowledge changed before the draft could save. Reload the chat and review the draft."],
  ["no_proposal", "This proposal is no longer available. Reload the chat to see the latest turn."],
  ["key_reuse", "This confirmation key is already in use. Reload the chat before trying again."],
]);
const knowledgeRevisionDetails = knowledgeRevision.omit({ title: true, notes: true }).keyof().options;

function draftMessage(draft: KnowledgeDraftState, saving: boolean) {
  if (draft.state === "reconcile") return draft.message;
  if (draft.state !== "submitted") return;
  if (!saving) return "Doc couldn’t tell if this saved. Retry the same request or reload the chat.";
  return `${draft.command.action === "save_draft" ? "Saving draft" : "Approving live"}…`;
}

function correctionNotice(refusal: z.infer<typeof saveRefusal> | undefined, edits: KnowledgeCommand["edits"]) {
  let fields = refusal?.fields;
  if (fields?.length === 1 && fields[0] === "edits") {
    const validation = knowledgeEditsValidation.safeParse(edits ?? {});
    fields = validation.success ? undefined : [...new Set(validation.error.issues.map(({ path }) => path.join(".")))];
  }
  return (
    knowledgeCorrections.get(refusal?.error ?? "") ?? {
      message: "Doc couldn’t save this draft. Check your edits and try again.",
      fields,
    }
  );
}

export function KnowledgeRows({
  field,
  rows,
  invalid,
  onChange,
}: {
  field: "scopes" | "sources";
  rows: KnowledgeRow[];
  invalid: (path: string) => boolean;
  onChange: (rows: KnowledgeRow[]) => void;
}) {
  const [keys, setKeys] = useState(() => rows.map(() => crypto.randomUUID()));
  const singular = field === "scopes" ? "Scope" : "Source";
  const fields = Object.keys(field === "scopes" ? knowledgeScope.shape : knowledgeSource.shape);
  return (
    <details open={rows.length > 0 || invalid(field)}>
      <summary>
        {knowledgeFieldLabel(field)} ({rows.length})
      </summary>
      {rows.map((row, index) => (
        <fieldset key={keys[index]} className="doc-chat__knowledge-row">
          <legend>
            {singular} {index + 1}
          </legend>
          {fields.map((name) => (
            <label key={name}>
              {knowledgeFieldLabel(name)}
              <input
                value={row[name] ?? ""}
                aria-invalid={invalid(`${field}.${index}.${name}`) || undefined}
                onChange={(event) => {
                  const next = { ...row };
                  const value = event.currentTarget.value;
                  if (value) next[name] = value;
                  else delete next[name];
                  onChange(rows.map((entry, position) => (position === index ? next : entry)));
                }}
              />
            </label>
          ))}
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => {
              setKeys(keys.filter((_, position) => position !== index));
              onChange(rows.filter((_, position) => position !== index));
            }}
          >
            Remove {singular.toLowerCase()} {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        onClick={() => {
          setKeys([...keys, crypto.randomUUID()]);
          onChange([...rows, {}]);
        }}
      >
        Add {singular.toLowerCase()}
      </button>
    </details>
  );
}

export function KnowledgeDraftCard({
  turnId,
  proposal,
  storage,
  docFetch,
  primaryClass,
  onSaved,
  onReload,
}: {
  turnId: string;
  proposal: KnowledgeDraft;
  storage: TextDraft;
  docFetch: DocFetch;
  primaryClass: string;
  onSaved: (result: KnowledgeReceipt) => void;
  onReload: () => void;
}) {
  const [deferred, setDeferred] = useState(false);
  const [draft, setDraft] = useState<KnowledgeDraftState>(() => {
    return knowledgeDraftState.safeParse(readDraftJson(storage.read())).data ?? { state: "editing", edits: {} };
  });
  const [notice, setNotice] = useState<{ message: string; fields?: string[] | undefined }>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const edits = (draft.state === "submitted" ? draft.command.edits : draft.edits) ?? {};
  const lesson = proposal.knowledge_kind === "lesson";
  const gates = edits.gate_on ?? proposal.gate_on ?? [];
  const links = edits.concept_links ?? proposal.concept_links ?? [];
  const predecessors = edits.supersedes_item_ids ?? proposal.supersedes_item_ids ?? [];
  const message = draftMessage(draft, saving);

  useEffect(() => () => request.current?.abort(), []);

  function write(next: KnowledgeDraftState) {
    storage.write(JSON.stringify(next));
    setDraft(next);
  }

  function changeArray<K extends Exclude<keyof KnowledgeEdits, "revision">>(
    field: K,
    value: NonNullable<KnowledgeEdits[K]>,
  ) {
    const next = knowledgeDraftEdits.parse({ ...edits, [field]: value });
    // Null and omitted selectors on an array row have the same meaning to the Engine.
    const comparable = (rows: unknown) => JSON.stringify(rows, (_key, entry: unknown) => entry ?? undefined);
    if (comparable(next[field]) === comparable(proposal[field] ?? [])) delete next[field];
    write({ state: "editing", edits: next });
  }

  function changeRevision(field: keyof KnowledgeDraft["revision"], value: string) {
    const revision = { ...edits.revision };
    if (value === String(proposal.revision[field] ?? "")) {
      delete revision[field];
    } else if (field === "title") {
      revision.title = value;
    } else {
      revision[field] = value || null;
    }
    const next = { ...edits };
    if (Object.keys(revision).length) next.revision = revision;
    else delete next.revision;
    write({ state: "editing", edits: next });
  }

  function confirm(action: KnowledgeCommand["action"]) {
    if (draft.state !== "editing") return;
    const submittedEdits = { ...edits };
    if (edits.revision) {
      const revision = { ...edits.revision };
      for (const field of knowledgeAmountFields) {
        const value = revision[field];
        if (typeof value !== "string" || knowledgeDecimal.test(value)) continue;
        const amount = Number(value);
        if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) && Number.isFinite(amount)) revision[field] = amount;
      }
      submittedEdits.revision = revision;
    }
    void submit(
      knowledgeDraftCommand.parse({
        action,
        idempotency_key: crypto.randomUUID(),
        ...(Object.keys(submittedEdits).length > 0 && { edits: submittedEdits }),
      }),
    );
  }

  async function submit(command: KnowledgeCommand) {
    if (request.current) return;
    const frozen = { state: "submitted", command } satisfies KnowledgeDraftState;
    const snapshot = JSON.stringify(frozen);
    storage.write(snapshot);
    if (storage.read() !== snapshot) {
      setNotice({
        message:
          "Doc couldn’t store this confirmation for retry. Check that session storage is available and try again.",
      });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setDraft(frozen);
    setSaving(true);
    setNotice(undefined);
    try {
      const { result } = await docFetch(confirmationPath(turnId), saveResponse, {
        body: command,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result.kind !== "knowledge_draft" || result.action !== command.action)
        throw Error("Invalid Knowledge confirmation");
      onSaved(result);
    } catch (error) {
      if (controller.signal.aborted || !(error instanceof DocRequestFailed)) return;
      const refusal = saveRefusal.safeParse(error.payload).data;
      if (error.status === 400 || error.status === 422) {
        setNotice(correctionNotice(refusal, command.edits));
        write({ state: "editing", edits });
      } else if ([401, 403, 404, 409].includes(error.status)) {
        write({
          state: "reconcile",
          edits,
          message:
            knowledgeConflicts.get(refusal?.error ?? "") ??
            "The draft couldn’t be confirmed. Reload the chat to check whether it is available.",
        });
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  function invalid(path: string) {
    return Boolean(
      notice?.fields?.some((field) => {
        const name = field.replace(/^edits\./, "");
        return name === path || name.startsWith(`${path}.`) || path.startsWith(`${name}.`);
      }),
    );
  }

  function revisionInput(field: keyof KnowledgeDraft["revision"]) {
    const props = {
      id: `knowledge-${turnId}-${field}`,
      value:
        (edits.revision && Object.hasOwn(edits.revision, field) ? edits.revision[field] : proposal.revision[field]) ??
        "",
      "aria-invalid": invalid(`revision.${field}`) || undefined,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        changeRevision(field, event.currentTarget.value),
    };
    return (
      <label key={field} htmlFor={props.id}>
        {knowledgeFieldLabel(field)}
        {field === "notes" ? <textarea {...props} /> : <input {...props} />}
      </label>
    );
  }

  function listInput(field: "topics" | "supersedes_item_ids", values: string[]) {
    return (
      <label>
        {knowledgeFieldLabel(field)} (comma-separated)
        <input
          defaultValue={values.join(", ")}
          aria-invalid={invalid(field) || undefined}
          onChange={(event) =>
            changeArray(
              field,
              event.currentTarget.value
                .split(",")
                .map((part) => part.trim())
                .filter(Boolean),
            )
          }
        />
      </label>
    );
  }

  function actions() {
    return draft.state === "editing" ? (
      <>
        <button className={primaryClass} type="button" onClick={() => confirm("save_draft")}>
          Save draft for review
        </button>
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => confirm("approve_live")}>
          Approve live now
        </button>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(true)}>
          Not now
        </button>
      </>
    ) : (
      !saving && (
        <>
          {draft.state === "submitted" && (
            <button className={primaryClass} type="button" onClick={() => void submit(draft.command)}>
              Retry
            </button>
          )}
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => {
              if (draft.state === "reconcile") write({ state: "editing", edits });
              onReload();
            }}
          >
            Reload chat
          </button>
        </>
      )
    );
  }

  const titleId = `knowledge-draft-${turnId}`;
  if (deferred)
    return (
      <p className="doc-chat__saved">
        <span>Not now · Knowledge draft · {words(proposal.knowledge_kind)}</span>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setDeferred(false)}>
          Review
        </button>
      </p>
    );
  return (
    <section
      className="v2-decision-card doc-chat__proposal doc-chat__knowledge"
      aria-labelledby={titleId}
      aria-busy={saving}
    >
      <h3 id={titleId}>Knowledge draft</h3>
      <p>{words(proposal.knowledge_kind)}</p>
      <p className="doc-chat__proposal-for">Review the content and sources before saving to shared Knowledge.</p>
      {lesson && <p>Live approval saves this lesson as a historical reference.</p>}
      <fieldset disabled={draft.state !== "editing"}>
        {revisionInput("title")}
        {revisionInput("notes")}
        <details
          open={knowledgeRevisionDetails.some(
            (field) =>
              edits.revision?.[field] != null || proposal.revision[field] != null || invalid(`revision.${field}`),
          )}
        >
          <summary>Revision details</summary>
          <div className="doc-chat__knowledge-row">{knowledgeRevisionDetails.map(revisionInput)}</div>
        </details>
        {listInput("topics", edits.topics ?? proposal.topics)}
        <KnowledgeRows
          field="scopes"
          rows={edits.scopes ?? proposal.scopes}
          invalid={invalid}
          onChange={(rows) => changeArray("scopes", rows)}
        />
        <KnowledgeRows
          field="sources"
          rows={edits.sources ?? proposal.sources}
          invalid={invalid}
          onChange={(rows) => changeArray("sources", rows)}
        />
        {proposal.knowledge_kind === "company_rule" && (
          <fieldset className="doc-chat__knowledge-gates" aria-invalid={invalid("gate_on") || undefined}>
            <legend>Gates</legend>
            {knowledgeGate.options.map((gate) => (
              <label key={gate} className="doc-chat__plan-choice">
                <input
                  type="checkbox"
                  checked={gates.includes(gate)}
                  onChange={(event) =>
                    changeArray(
                      "gate_on",
                      event.currentTarget.checked ? [...gates, gate] : gates.filter((value) => value !== gate),
                    )
                  }
                />
                {words(gate)}
              </label>
            ))}
          </fieldset>
        )}
        {links.length > 0 && (
          <div>
            <h3>Concept links</h3>
            <ul>
              {[...new Set(links.map(({ concept, enforcement }) => `${concept} · ${words(enforcement)}`))].map(
                (link) => (
                  <li key={link}>{link}</li>
                ),
              )}
            </ul>
            <button className="v2-btn v2-btn--secondary" type="button" onClick={() => changeArray("concept_links", [])}>
              Remove concept links
            </button>
          </div>
        )}
        {(!lesson || predecessors.length > 0) && listInput("supersedes_item_ids", predecessors)}
      </fieldset>
      {(notice || message) && (
        <p role={saving ? "status" : "alert"}>
          {notice?.message ?? message} {notice?.fields?.map(knowledgeErrorLabel).join(", ")}
        </p>
      )}
      <div className="doc-chat__knowledge-actions">{actions()}</div>
    </section>
  );
}

export function SavedKnowledgeDraft({
  receipt,
  storage,
}: {
  receipt: KnowledgeReceipt;
  storage: TextDraft | false | undefined;
}) {
  useEffect(() => {
    if (storage) storage.write("");
  }, [storage]);
  const label = { draft: "Saved as draft", approved: "Approved live", reference: "Saved as historical reference" };
  return (
    <p className="doc-chat__saved" data-tone="ok">
      <Icon path={icons.check} />
      <span>
        <span>{label[receipt.status]}</span> · <a href={receipt.href}>Open Knowledge revision</a>
      </span>
    </p>
  );
}
