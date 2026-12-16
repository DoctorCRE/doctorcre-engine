import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AttributedDraft, DraftText } from "../../../../shared/doc.ts";
import type { EmailRewrite } from "../../../../shared/doc-writing.ts";
import { UnconfirmedRewrite, WritingChanged } from "../draft-steering.ts";
import type { DraftEdit } from "./draft-edits.ts";
import { instructionFor, type Passage, requestEmail, selectedPassage, withinPassage } from "./email-edit.ts";

type Mode = "Ask" | "Leave note" | "Email";
export type EmailMemory = {
  mode?: Mode;
  brief?: string;
  submitted?: string;
  note?: string;
  previous?: DraftEdit | undefined;
  stale?: boolean;
  source?: string;
};
type Host = {
  memory: EmailMemory;
  mode: Mode;
  choose(mode: Mode): void;
  available: boolean;
  register(enabled: boolean): void;
  slot: HTMLDivElement | null;
  mount(element: HTMLDivElement | null): void;
};
const Context = createContext<Host | null>(null);

export function EmailHost({ memory, children }: { memory: EmailMemory | undefined; children: ReactNode }) {
  const [mode, setMode] = useState<Mode>(memory?.mode ?? "Ask");
  useLayoutEffect(() => setMode(memory?.mode ?? "Ask"), [memory]);
  const [available, register] = useState(false);
  const [slot, mount] = useState<HTMLDivElement | null>(null);
  const choose = (next: Mode) => {
    if (memory) memory.mode = next;
    setMode(next);
  };
  const host = memory ? { memory, mode, choose, available, register, slot, mount } : null;
  return <Context value={host}>{children}</Context>;
}

export function ComposerModes({
  children,
  canLeave,
  label,
}: {
  children: ReactNode;
  canLeave: boolean;
  label: string;
}) {
  const host = useContext(Context);
  if (!host?.available) return children;
  const modes: Mode[] = canLeave ? ["Ask", "Leave note", "Email"] : ["Ask", "Email"];
  const mode = modes.includes(host.mode) ? host.mode : "Ask";
  return (
    <>
      <fieldset className="home-email-modes" aria-label="Composer">
        {modes.map((name) => (
          <button
            key={name}
            type="button"
            className="v2-btn v2-btn--quiet"
            aria-pressed={mode === name}
            onClick={() => host.choose(name)}
          >
            {name}
          </button>
        ))}
        <span title={label}>{label}</span>
      </fieldset>
      {mode === "Email" ? <div className="home-email-slot" ref={host.mount} /> : children}
    </>
  );
}

export function useComposer() {
  return useContext(Context);
}

type Editor = {
  target: EmailRewrite["target"];
  text: DraftText;
  basis: string;
  disabled: boolean;
  apply(copy: AttributedDraft): void;
  undo: (() => void) | undefined;
  refresh?: (signal: AbortSignal) => Promise<void>;
};

type Progress = { state: "ready" | "queued" | "working" } | { state: "question" | "error"; message: string };
const questions = {
  time: "What time should I include?",
  amount: "What amount should I use?",
  recipient: "Who is this for?",
  commitment: "What can I promise?",
  context: "What should the email say?",
};

export function useEmailEditor(editor: Editor | null) {
  const host = useComposer();
  const register = host?.register;
  const bound = !!host && !!editor;
  const active = bound && host.mode === "Email";
  const memory = host?.memory;
  const [blocked, setBlocked] = useState(false);
  const [selected, setSelection] = useState<{ text: DraftText; passage: Passage }>();
  const selection = selected && selected.text === editor?.text ? selected.passage : undefined;
  const source =
    (active || memory?.source) && editor?.target.kind === "reply" && !editor.disabled ? editor.basis : undefined;
  const [stale, setStale] = useState(memory?.stale ?? false);
  useLayoutEffect(() => {
    if (!bound || !register) return;
    register(true);
    return () => register(false);
  }, [register, bound]);
  useLayoutEffect(() => {
    if (!source || !memory) return;
    if (memory.source && memory.source !== source) memory.stale = true;
    memory.source = source;
    setStale(memory.stale ?? false);
  }, [memory, source]);
  function select(field: HTMLTextAreaElement) {
    if (!editor) return;
    const next = selectedPassage(editor.text, field.selectionStart, field.selectionEnd);
    if (next?.start !== selection?.start || next?.end !== selection?.end)
      setSelection({ text: editor.text, passage: next });
  }
  function review(required: boolean) {
    if (memory) memory.stale = required;
    setStale(required);
  }
  const slot = active && host.slot;
  return {
    bound,
    active,
    select,
    blocked: bound && (stale || (active && blocked)),
    composer:
      bound && stale && !active ? (
        <button type="button" onClick={() => host.choose("Email")}>
          Writing context changed. Review the draft again.
        </button>
      ) : (
        slot &&
        createPortal(
          <EmailComposer
            editor={editor}
            memory={host.memory}
            selection={selection}
            block={setBlocked}
            stale={stale}
            review={review}
          />,
          slot,
        )
      ),
    actions: (actions: ReactNode) => (slot ? createPortal(actions, slot) : actions),
  };
}

function EmailComposer({
  editor,
  memory,
  selection,
  block,
  stale,
  review,
}: {
  editor: Editor;
  memory: EmailMemory;
  selection: Passage;
  block: (value: boolean) => void;
  stale: boolean;
  review: (required: boolean) => void;
}) {
  const { text, target, basis, disabled, undo, refresh } = editor;
  const [brief, setBrief] = useState(memory.brief ?? "");
  const [progress, setProgress] = useState<Progress>({ state: "ready" });
  const request = useRef<{
    controller: AbortController;
    text: DraftText;
    targetKey: string;
    basis: string;
    selection: Passage;
  } | null>(null);
  const uncertain = useRef<{ key: string; instruction: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const waiting = progress.state === "queued" || progress.state === "working";
  const question = progress.state === "question";
  const targetKey = JSON.stringify(target);
  function cancel() {
    request.current?.controller.abort();
    request.current = null;
    uncertain.current = null;
    setProgress({ state: "ready" });
  }
  useLayoutEffect(() => () => request.current?.controller.abort(), []);
  useLayoutEffect(() => {
    const pending = request.current;
    if (
      pending &&
      (disabled ||
        pending.text !== text ||
        pending.basis !== basis ||
        pending.targetKey !== targetKey ||
        pending.selection !== selection)
    )
      cancel();
  });
  function start() {
    cancel();
    const controller = new AbortController();
    request.current = { controller, text, targetKey, basis, selection };
    return controller.signal;
  }
  useLayoutEffect(() => {
    block(waiting || question);
    return () => block(false);
  }, [waiting, question, block]);
  function edit(value: string) {
    if (!question) cancel();
    memory.brief = value;
    setBrief(value);
  }
  const tooLong = (value: string) => [...instructionFor(value, selection)].length > 4000;
  async function write(custom?: string) {
    const wording = custom ?? brief;
    if (stale || disabled || !wording.trim() || tooLong(wording)) return;
    const instruction = instructionFor(wording, selection);
    const key = uncertain.current?.instruction === instruction ? uncertain.current.key : crypto.randomUUID();
    const signal = start();
    memory.submitted = wording;
    setProgress({ state: "queued" });
    try {
      const result = await requestEmail(
        { target, subject: text.subject, body: text.body, instruction, idempotency_key: key },
        signal,
        (state) => {
          if (!signal.aborted) setProgress({ state });
        },
      );
      if (signal.aborted) return;
      if (result.state === "clarify") {
        setProgress({ state: "question", message: questions[result.need] });
      } else if (!withinPassage(result, selection)) {
        setProgress({ state: "error", message: "Review the selected wording" });
      } else {
        if (!custom) {
          memory.brief = "";
          setBrief("");
        }
        cancel();
        editor.apply(result);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof WritingChanged) {
        review(true);
        setProgress({ state: "ready" });
      } else {
        if (error instanceof UnconfirmedRewrite) uncertain.current = { key, instruction };
        setProgress({
          state: "error",
          message: error instanceof Error ? error.message : "Doc couldn’t rewrite this draft.",
        });
      }
    }
  }
  async function reviewDraft() {
    const signal = start();
    try {
      await refresh?.(signal);
      if (!signal.aborted) review(false);
    } catch {
      if (!signal.aborted) setProgress({ state: "error", message: "Couldn’t refresh the draft. Try again." });
    }
  }
  const overflow = tooLong(brief);
  return (
    <form
      aria-label="Email"
      className="home-email"
      onSubmit={(event) => {
        event.preventDefault();
        void write();
      }}
    >
      {selection && <span className="home-email-selection">Only change “{selection.text}”</span>}
      <div className="v2-field home-ask-doc-box">
        <textarea
          rows={2}
          ref={field}
          value={brief}
          aria-label="Email instructions"
          placeholder="What should change?"
          aria-invalid={overflow}
          data-dirty={!!brief || undefined}
          onChange={(event) => edit(event.currentTarget.value)}
        />
        <button
          type="submit"
          className="v2-btn v2-btn--secondary"
          disabled={disabled || stale || overflow || !brief.trim()}
        >
          Rewrite
        </button>
      </div>
      {overflow && <p role="alert">Use up to 4,000 characters, including the selection range.</p>}
      <div className="home-email-tools">
        {(["Shorter", "Warmer", "More direct"] as const).map((label) => (
          <button
            key={label}
            type="button"
            className="v2-btn v2-btn--quiet"
            disabled={disabled || stale || tooLong(label)}
            onClick={() => void write(label)}
          >
            {label}
          </button>
        ))}
        {undo && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            disabled={disabled || stale}
            onClick={() => {
              cancel();
              undo();
            }}
          >
            Undo
          </button>
        )}
        {memory.submitted && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            onClick={() => {
              edit(memory.submitted ?? "");
              field.current?.focus();
            }}
          >
            Edit instructions
          </button>
        )}
      </div>
      {stale && (
        <div>
          <span role="status">Writing context changed. Review the draft again.</span>{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void reviewDraft()}>
            Review draft
          </button>
        </div>
      )}
      {progress.state !== "ready" && (
        <div className="home-email-progress">
          <span role="status">
            {"message" in progress ? progress.message : progress.state === "queued" ? "Waiting for Doc" : "Rewriting"}
          </span>
          {(waiting || question) && (
            <button type="button" className="v2-btn v2-btn--quiet" onClick={cancel}>
              Cancel
            </button>
          )}
        </div>
      )}
    </form>
  );
}
