import { Fragment, type Ref, useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { DocActionPreference, DocPreferences } from "../../../shared/doc.ts";
import {
  type DocExclusionRule,
  type DocExclusionRules,
  docExclusionScopes,
} from "../../../shared/doc-exclusion-rules.ts";
import type { DocLinkRequest } from "./doc-link.ts";
import { DocVoiceSettings } from "./doc-voice-settings.tsx";

const path = "/api/engine/doc/preferences";
const preference = z.object({
  key: z.string(),
  label: z.string(),
  scope: z.enum(["personal", "team"]),
  value: z.string(),
  default_value: z.string(),
  saved: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
});
const response = z.object({ preferences: z.array(preference) }) satisfies z.ZodType<DocPreferences>;
const receipt = z.object({ ok: z.literal(true) });
const suggestionPath = `${path}/suggestion`;
const suggestionExample = z.strictObject({
  kind: z.enum(["reply", "doc_email", "daily"]),
  date: z.iso.date(),
});
const suggestionSchema = z.discriminatedUnion("state", [
  z.strictObject({
    lesson: z.literal("shorter_drafts"),
    state: z.literal("offered"),
    offer_version: z.string().regex(/^[0-9a-f]{64}$/),
    examples: z.tuple([suggestionExample, suggestionExample, suggestionExample]),
  }),
  z.strictObject({
    lesson: z.literal("shorter_drafts"),
    state: z.literal("applied"),
    applied_revision: z.uuid(),
  }),
]);
const suggestionResponse = z.strictObject({ suggestion: suggestionSchema.nullable() });
const suggestionReceipt = suggestionResponse.extend({ outcome: z.enum(["used", "dismissed", "undone"]) });
const refusal = z.object({ error: z.literal("version_conflict") });
type Preference = z.infer<typeof preference>;
type Suggestion = z.infer<typeof suggestionSchema>;
type SuggestionAction =
  | { action: "use" | "dismiss"; offer_version: string }
  | { action: "undo"; applied_revision: string };
type Change = { key: string; value: string | null } | SuggestionAction;
type View = { kind: "loading" } | { kind: "error" } | { kind: "ready"; preferences: Preference[] };

const exampleLabels = { reply: "Reply edit", doc_email: "Doc email edit", daily: "Daily outreach edit" };
const exampleDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const outcomes = {
  used: "Preference saved.",
  dismissed: "Suggestion dismissed.",
  undone: "Draft length restored.",
};

function DraftLengthExample({ kind, date }: z.infer<typeof suggestionExample>) {
  return (
    <li>
      <span>{exampleLabels[kind]}</span>
      <time dateTime={date}>{exampleDate.format(new Date(date))}</time>
    </li>
  );
}

function DraftLengthSuggestion({
  suggestion,
  saving,
  save,
  card,
}: {
  suggestion: Suggestion;
  saving: boolean;
  save: (change: SuggestionAction) => void;
  card: Ref<HTMLElement>;
}) {
  const offered = suggestion.state === "offered";
  return (
    <section className="doc-preference-suggestion" aria-labelledby="draftLengthSuggestionTitle" ref={card}>
      <div>
        <h3 id="draftLengthSuggestionTitle">{offered ? "Use shorter drafts?" : "Short drafts enabled."}</h3>
        {offered && (
          <ul className="doc-suggestion-examples">
            <DraftLengthExample {...suggestion.examples[0]} />
            <DraftLengthExample {...suggestion.examples[1]} />
            <DraftLengthExample {...suggestion.examples[2]} />
          </ul>
        )}
      </div>
      <div className="pref-act">
        <button
          className={`v2-btn v2-btn--${offered ? "primary" : "secondary"}`}
          type="button"
          aria-disabled={saving}
          onClick={() =>
            save(
              offered
                ? { action: "use", offer_version: suggestion.offer_version }
                : { action: "undo", applied_revision: suggestion.applied_revision },
            )
          }
        >
          {offered ? "Use" : "Undo"}
        </button>
        {offered && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            aria-disabled={saving}
            onClick={() => save({ action: "dismiss", offer_version: suggestion.offer_version })}
          >
            Dismiss
          </button>
        )}
      </div>
    </section>
  );
}

function PreferenceRow({ row, busy, save }: { row: Preference; busy: boolean; save: (value: string | null) => void }) {
  const [value, setValue] = useState(row.value);
  const field = `doc-preference-${row.key}`;
  const name = row.label.toLowerCase();
  const defaultLabel = row.options.find((option) => option.value === row.default_value)?.label;
  return (
    <form
      className="setting-row"
      onSubmit={(event) => {
        event.preventDefault();
        save(value);
      }}
    >
      <label className="setting-text" htmlFor={field}>
        <span className="setting-name">{row.label}</span>
        <span className="setting-hint" id={`${field}-scope`}>
          {row.scope === "team" ? "Shared by both partners" : "Personal"}
        </span>
      </label>
      <select
        id={field}
        aria-label={row.label}
        aria-describedby={`${field}-scope`}
        value={value}
        disabled={busy}
        onChange={(event) => setValue(event.currentTarget.value)}
      >
        {row.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <div className="pref-act">
        <button
          className={`v2-btn ${value === row.value ? "v2-btn--secondary" : "v2-btn--primary"}`}
          type="submit"
          aria-label={`Save ${name}`}
          disabled={busy || value === row.value}
        >
          Save
        </button>
        {row.saved && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            aria-label={`Reset ${name}`}
            disabled={busy}
            onClick={() => save(null)}
          >
            {defaultLabel ? `Reset to ${defaultLabel}` : "Reset"}
          </button>
        )}
      </div>
    </form>
  );
}

async function readSuggestion(request: DocLinkRequest, signal: AbortSignal) {
  try {
    const read = await request(suggestionPath, { signal });
    if (read.ok) return suggestionResponse.parse(await read.json()).suggestion;
  } catch {
    if (!signal.aborted) console.warn("Couldn’t load the Doc suggestion.");
  }
}

function changeResult(saved: Response, body: unknown, change: Change) {
  const isSuggestion = "action" in change;
  if (saved.status === 409 && refusal.safeParse(body).success) {
    return { suggestion: null, message: isSuggestion ? "This suggestion changed." : "This preference changed." };
  }
  if (!saved.ok) throw Error("Doc preference save failed");
  if (isSuggestion) {
    const result = suggestionReceipt.parse(body);
    return { suggestion: result.suggestion, message: outcomes[result.outcome] };
  }
  receipt.parse(body);
  return {
    suggestion: change.key === "draft_length" ? null : undefined,
    message: change.value === null ? "Default restored." : "Preference saved.",
  };
}

export function DocPreferenceSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<{ intent: string; body: string } | null>(null);
  const writing = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const suggestionRead = useRef<AbortController | null>(null);
  const card = useRef<HTMLElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      suggestionRead.current?.abort();
      const controller = new AbortController();
      suggestionRead.current = controller;
      const readSignal = AbortSignal.any([signal, controller.signal]);
      void readSuggestion(request, readSignal).then((suggestion) => {
        if (!readSignal.aborted && suggestion !== undefined) setSuggestion(suggestion);
      });
      try {
        const read = await request(path, { signal });
        if (!read.ok) throw Error("Doc preferences unavailable");
        const { preferences } = response.parse(await read.json());
        if (!signal.aborted) setView({ kind: "ready", preferences });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setView({ kind: "loading" });
        setSuggestion(null);
        setNotice("");
        pending.current = null;
        lifetime.current = null;
        writing.current = false;
        setSaving(false);
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function save(change: Change) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || writing.current) return;
    const intent = JSON.stringify(change);
    if (pending.current?.intent !== intent) {
      pending.current = { intent, body: JSON.stringify({ ...change, idempotency_key: crypto.randomUUID() }) };
    }
    const isSuggestion = "action" in change;
    writing.current = true;
    setSaving(true);
    setNotice("");
    try {
      const saved = await request(isSuggestion ? suggestionPath : path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: pending.current.body,
        signal,
      });
      const body: unknown = await saved.json().catch(() => null);
      if (signal.aborted) return;
      if ([400, 404, 409].includes(saved.status)) pending.current = null;
      const result = changeResult(saved, body, change);
      pending.current = null;
      // An aria-disabled action keeps focus until its result replaces the card.
      if (card.current?.contains(document.activeElement)) status.current?.focus({ preventScroll: true });
      if (result.suggestion !== undefined) setSuggestion(result.suggestion);
      await load(signal);
      if (!signal.aborted) setNotice(result.message);
    } catch {
      if (!signal.aborted) {
        setNotice(
          isSuggestion ? "Couldn’t confirm the change. Try again." : "Couldn’t save the preference. Try again.",
        );
      }
    } finally {
      if (!signal.aborted) {
        writing.current = false;
        setSaving(false);
      }
    }
  }

  return (
    <>
      <section className="card doc-preference-settings" id="docPreferences" aria-labelledby="docPreferencesTitle">
        <h2 id="docPreferencesTitle">Doc preferences</h2>
        {view.kind === "ready" &&
          view.preferences.map((row) => (
            <Fragment key={row.key}>
              <PreferenceRow
                key={`${row.value}:${row.saved}`}
                row={row}
                busy={saving}
                save={(value) => void save({ key: row.key, value })}
              />
              {row.key === "draft_length" && suggestion && (
                <DraftLengthSuggestion
                  suggestion={suggestion}
                  saving={saving}
                  save={(change) => void save(change)}
                  card={card}
                />
              )}
            </Fragment>
          ))}
        {view.kind === "error" && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            onClick={() => {
              if (!lifetime.current) return;
              setView({ kind: "loading" });
              void load(lifetime.current.signal);
            }}
          >
            Retry
          </button>
        )}
        <p role="status" aria-label="Doc preferences status" tabIndex={-1} ref={status}>
          {view.kind === "loading"
            ? "Loading Doc preferences…"
            : view.kind === "error"
              ? "Couldn’t load Doc preferences."
              : saving
                ? "Saving…"
                : notice}
        </p>
      </section>
      <DocExclusionSettings request={request} />
      <DocVoiceSettings request={request} />
    </>
  );
}

const exclusionPath = "/api/engine/doc/exclusion-rules";
const exclusionRule = z.object({
  id: z.uuid(),
  scope: z.enum(docExclusionScopes),
  match_value: z.string(),
  label: z.string(),
  reason: z.string(),
  hit_count: z.number().int().nonnegative(),
  last_matched_at: z.string().nullable(),
  created_at: z.string(),
}) satisfies z.ZodType<DocExclusionRule>;
const exclusionResponse = z.object({
  rules: z.array(exclusionRule),
  can_undo: z.boolean(),
}) satisfies z.ZodType<DocExclusionRules>;
const revokeReceipt = z.object({ ok: z.literal(true), id: z.uuid() });
const scopeLabels = {
  sender_email: "Sender",
  sender_domain: "Sender domain",
  deal: "Deal",
  work_kind: "Kind of work",
} satisfies Record<DocExclusionRule["scope"], string>;
type ExclusionView = { kind: "loading" | "error" } | ({ kind: "ready" } & DocExclusionRules);

const matchedDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const blocked = ({ hit_count: count, last_matched_at: last }: DocExclusionRule) =>
  count
    ? `Blocked ${count} ${count === 1 ? "time" : "times"}${last ? `, last on ${matchedDate.format(new Date(last))}` : ""}`
    : "Not blocked yet";

function DocExclusionSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<ExclusionView>({ kind: "loading" });
  const [undoing, setUndoing] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  // A retried Undo reuses its key, so a lost response cannot revoke twice under two receipts.
  const keys = useRef(new Map<string, string>());

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const read = await request(exclusionPath, { signal });
        if (!read.ok) throw Error("Remembered exclusions unavailable");
        const rules = exclusionResponse.parse(await read.json());
        if (!signal.aborted) setView({ kind: "ready", ...rules });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setView({ kind: "loading" });
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function undo(rule: DocExclusionRule) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || undoing) return;
    const idempotency_key = keys.current.get(rule.id) ?? crypto.randomUUID();
    keys.current.set(rule.id, idempotency_key);
    setUndoing(true);
    setNotice("");
    let message = `Stopped remembering ${rule.label}.`;
    try {
      const response = await request(`${exclusionPath}/${rule.id}/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key }),
        signal,
      });
      if (response.ok) revokeReceipt.parse(await response.json());
      else if (response.status !== 404) throw Error("Undo refused");
      keys.current.delete(rule.id);
    } catch {
      message = "Couldn’t undo. Try again.";
    }
    if (signal.aborted) return;
    await load(signal);
    if (signal.aborted) return;
    setNotice(message);
    setUndoing(false);
  }

  return (
    <section className="card doc-preference-settings" id="docExclusions" aria-labelledby="docExclusionsTitle">
      <h2 id="docExclusionsTitle">Remembered exclusions</h2>
      {view.kind === "ready" && view.rules.length === 0 && (
        <p>Nothing remembered. Choose “Not mine, remember this” when you drop a Home card.</p>
      )}
      {view.kind === "ready" &&
        view.rules.map((rule) => (
          <div className="setting-row" key={rule.id}>
            <span className="setting-text">
              <span className="setting-name">{rule.label}</span>
              <span className="setting-hint">
                {scopeLabels[rule.scope]} · {rule.reason} · {blocked(rule)}
              </span>
            </span>
            <div className="pref-act">
              <button
                className="v2-btn v2-btn--secondary"
                type="button"
                aria-label={`Undo ${rule.label}`}
                disabled={!view.can_undo || undoing}
                onClick={() => void undo(rule)}
              >
                Undo
              </button>
            </div>
          </div>
        ))}
      {view.kind === "error" && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) {
              setView({ kind: "loading" });
              void load(signal);
            }
          }}
        >
          Retry remembered exclusions
        </button>
      )}
      <p role="status" aria-label="Remembered exclusions status">
        {view.kind === "loading"
          ? "Loading remembered exclusions…"
          : view.kind === "error"
            ? "Couldn’t load remembered exclusions."
            : undoing
              ? "Undoing…"
              : notice}
      </p>
    </section>
  );
}

const actionPath = "/api/engine/doc/action-preferences";
const actionChoice = z.enum(["current_rules", "always_ask"]) satisfies z.ZodType<DocActionPreference["choice"]>;
const configurablePreference = z.object({
  action_kind: z.enum(["filing", "next_step"]),
  choice: actionChoice,
  locked: z.boolean(),
  fixed: z.literal(false),
});
const actionPreference = z.discriminatedUnion("action_kind", [
  configurablePreference,
  z.object({
    action_kind: z.literal("send_email"),
    choice: z.literal("always_ask"),
    locked: z.literal(false),
    fixed: z.literal(true),
  }),
]);
const actionResponse = z.object({
  preferences: z
    .array(actionPreference)
    .length(3)
    .refine((rows) => new Set(rows.map((row) => row.action_kind)).size === 3),
}) satisfies z.ZodType<DocPreferences<DocActionPreference>>;

type ActionPreference = z.infer<typeof actionPreference>;
type ActionChoice = z.infer<typeof actionChoice>;
type ActionEdit = { action_kind: z.infer<typeof configurablePreference>["action_kind"]; choice: ActionChoice };

const actionLabels = { filing: "Filing", next_step: "Next steps", send_email: "Sending email" };
const choiceLabels = { current_rules: "Current rules", always_ask: "Always ask" };

function ActionPreferenceRow({
  row,
  saving,
  save,
}: {
  row: ActionPreference;
  saving: boolean;
  save: (edit: ActionEdit) => void;
}) {
  const [choice, setChoice] = useState(row.choice);
  const label = actionLabels[row.action_kind];
  const field = `doc-action-${row.action_kind}`;
  if (row.fixed || row.locked) {
    return (
      <fieldset className="setting-row action-policy-row" aria-label={label}>
        <span className="setting-text">
          <span className="setting-name">{label}</span>
          {row.locked && <span className="setting-hint">Locked by owner</span>}
        </span>
        <span>{choiceLabels[row.choice]}</span>
      </fieldset>
    );
  }
  return (
    <form
      className="setting-row"
      onSubmit={(event) => {
        event.preventDefault();
        save({ action_kind: row.action_kind, choice });
      }}
    >
      <label className="setting-text setting-name" htmlFor={field}>
        {label}
      </label>
      <select
        id={field}
        value={choice}
        disabled={saving}
        onChange={(event) => setChoice(actionChoice.parse(event.currentTarget.value))}
      >
        {actionChoice.options.map((value) => (
          <option key={value} value={value}>
            {choiceLabels[value]}
          </option>
        ))}
      </select>
      <div className="pref-act">
        <button
          className={`v2-btn ${choice === row.choice ? "v2-btn--secondary" : "v2-btn--primary"}`}
          type="submit"
          aria-label={`Save ${label.toLowerCase()}`}
          disabled={saving || choice === row.choice}
        >
          Save
        </button>
      </div>
    </form>
  );
}

type ActionView = { kind: "loading" | "error" } | { kind: "ready"; preferences: ActionPreference[] };

export function DocActionPreferenceSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<ActionView>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await request(actionPath, { signal });
        if (!response.ok) throw Error("Assistant preferences unavailable");
        const { preferences } = actionResponse.parse(await response.json());
        if (!signal.aborted) setView({ kind: "ready", preferences });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setView({ kind: "loading" });
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function save(edit: ActionEdit) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || saving) return;
    setSaving(true);
    setNotice("");
    let message: string;
    try {
      const response = await request(actionPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
        signal,
      });
      if (response.ok) {
        receipt.parse(await response.json());
        message = "Preference saved.";
      } else {
        message = "Couldn’t save this choice.";
      }
    } catch {
      message = "Couldn’t confirm this choice.";
    }
    if (signal.aborted) return;
    await load(signal);
    if (signal.aborted) return;
    setNotice(message);
    setSaving(false);
  }

  return (
    <section className="card doc-preference-settings" id="docAssistant" aria-labelledby="docAssistantSettingsTitle">
      <h2 id="docAssistantSettingsTitle">Assistant</h2>
      {view.kind === "ready" &&
        view.preferences.map((row) => (
          <ActionPreferenceRow
            key={`${row.action_kind}:${row.choice}:${row.locked}`}
            row={row}
            saving={saving}
            save={(edit) => void save(edit)}
          />
        ))}
      {view.kind === "error" && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) {
              setView({ kind: "loading" });
              void load(signal);
            }
          }}
        >
          Retry Assistant preferences
        </button>
      )}
      <p role="status">
        {view.kind === "loading"
          ? "Loading Assistant preferences…"
          : view.kind === "error"
            ? "Couldn’t load Assistant preferences."
            : saving
              ? "Saving…"
              : notice}
      </p>
    </section>
  );
}
