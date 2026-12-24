import { type FormEvent, useId, useRef, useState } from "react";
import type { Named } from "../../../../shared/relationships-core.ts";
import { type Origin, type OriginKind, originKinds } from "../../../../shared/relationships-origin.ts";
import { privateSession, sessionFetch } from "../js/private-session.ts";
import { ReferrerPicker } from "../referrer-picker.tsx";
import { type createRelationshipsClient, RelationshipsError } from "./client.ts";

const labels: Record<OriginKind, string> = {
  unanswered: "Unanswered",
  referred: "Referred",
  returning: "Returning client",
  direct: "Found us directly",
  unknown: "Unknown",
  disputed: "Disputed",
};

type Draft = { kind: OriginKind; source: Named | null; citation: string | null };
type Attempt = { payload: string; key: string };
type Props = {
  origin: Origin;
  save: ReturnType<typeof createRelationshipsClient>["save"];
  refresh: () => void;
  blocked: string | null;
};

export function OriginQuestion({ origin, save, refresh, blocked }: Props) {
  const label = useId();
  const reason = useId();
  const [edits, setEdits] = useState<Draft>();
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const attempt = useRef<Attempt>(undefined);
  const draft = edits ?? { kind: origin.kind, source: origin.source, citation: origin.introduction_id };
  const { kind, source, citation } = draft;

  function edit(next: Draft) {
    setEdits(next);
    setMessage(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || saving || privateSession()?.readOnly) return;
    const base = { deal_id: origin.deal.id, version: origin.version };
    const fields =
      kind === "referred"
        ? source && { ...base, kind, source_party_id: source.id, ...(citation && { introduction_id: citation }) }
        : { ...base, kind };
    if (!fields) return;
    const payload = JSON.stringify(fields);
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
    const command = { ...fields, idempotency_key: attempt.current.key };
    setSaving(true);
    setMessage(null);
    try {
      await save("deal-origin", command);
      attempt.current = undefined;
      setEdits(undefined);
      refresh();
    } catch (error) {
      setMessage(error instanceof RelationshipsError ? error.message : "Couldn't save the origin. Try again.");
      if (error instanceof RelationshipsError && error.refusal?.error === "version_conflict") {
        setEdits(draft);
        refresh();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="relationships-origin" onSubmit={submit}>
      <p>
        Current origin:{" "}
        {origin.kind === "referred" && origin.source ? `Referred by ${origin.source.name}` : labels[origin.kind]}
      </p>
      {blocked && <p id={reason}>{blocked}</p>}
      <fieldset disabled={Boolean(blocked) || saving} aria-describedby={blocked ? reason : undefined}>
        <label htmlFor={label}>Deal origin</label>
        <select
          id={label}
          className="v2-field"
          value={kind}
          onChange={(event) => {
            const value = event.currentTarget.value;
            const selected = originKinds.find((option) => option === value);
            if (selected) edit({ ...draft, kind: selected });
          }}
        >
          {originKinds.map((option) => (
            <option key={option} value={option}>
              {labels[option]}
            </option>
          ))}
        </select>
        {kind === "referred" && <ReferralFields origin={origin} draft={draft} edit={edit} />}
        <button className="v2-btn v2-btn--primary" type="submit" disabled={kind === "referred" && !source}>
          {saving ? "Saving origin…" : "Save origin"}
        </button>
      </fieldset>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}

function ReferralFields({ origin, draft, edit }: { origin: Origin; draft: Draft; edit: (value: Draft) => void }) {
  const { kind, source, citation } = draft;
  const citations = new Map<string, string>();
  for (const suggestion of origin.suggestions) {
    if (suggestion.source.id === source?.id && suggestion.introduction_id) {
      citations.set(suggestion.introduction_id, suggestion.fact.text);
    }
  }
  if (origin.introduction_id && source?.id === origin.source?.id && !citations.has(origin.introduction_id)) {
    citations.set(origin.introduction_id, "Saved introduction");
  }

  return (
    <>
      <ReferrerPicker
        request={sessionFetch}
        value={source}
        change={(source) => edit({ kind, source, citation: null })}
        exclude={origin.client?.id}
      />
      {!source &&
        [...new Map(origin.suggestions.map(({ source }) => [source.id, source])).values()].map((suggested) => (
          <button
            key={suggested.id}
            type="button"
            className="v2-btn v2-btn--secondary"
            onClick={() => edit({ kind, source: suggested, citation: null })}
          >
            Use {suggested.name} as referrer
          </button>
        ))}
      {source && (citations.size > 0 || citation) && (
        <label>
          Cite an introduction
          <select
            className="v2-field"
            value={citation ?? ""}
            onChange={(event) => edit({ ...draft, citation: event.currentTarget.value || null })}
          >
            <option value="">No introduction</option>
            {citation && !citations.has(citation) && <option value={citation}>Previously selected introduction</option>}
            {[...citations].map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
