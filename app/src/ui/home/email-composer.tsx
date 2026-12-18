import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AttributedDraft, DraftText } from "../../../../shared/doc.ts";
import type { Destinations, EmailRewrite, NewRecord } from "../../../../shared/doc-writing.ts";
import {
  DocRequestFailed,
  docEmailDraft,
  type EmailDraft,
  EmailDraftCard,
  type EmailFetch,
  type PolishProps,
  readDraftJson,
  type WeeklyCardConfig,
} from "../doc-email-card.tsx";
import type { DocLinkRequest } from "../doc-link.ts";
import { RewriteRefusal, UnconfirmedRewrite, WritingChanged } from "../draft-steering.ts";
import type { DraftEdit, TextDraft } from "./draft-edits.ts";
import {
  composition,
  instructionFor,
  type Passage,
  type ReplyOffer,
  readDestinations,
  reopenEmail,
  replyOffer,
  requestEmail,
  type SavedTurn,
  savedTurn,
  saveReply,
  selectedPassage,
  withinPassage,
  writeEmail,
} from "./email-edit.ts";

type Mode = "Ask" | "Leave note" | "Email";
export type EmailMemory = {
  mode?: Mode;
  brief?: string;
  submitted?: string;
  note?: string;
  previous?: DraftEdit | undefined;
  stale?: boolean;
  source?: string;
  proposal?: ProposalCopy;
};
export type BoundEmail = { record: NewRecord; request: DocLinkRequest; actor: string; key: string };
type Host = {
  bound: BoundEmail | undefined;
  writing: boolean;
  toggle: () => void;
  saved: SavedTurn | undefined;
  save: (receipt: SavedTurn) => void;
  memory: EmailMemory;
  mode: Mode;
  choose(mode: Mode): void;
  available: boolean;
  register(enabled: boolean): void;
  slot: HTMLDivElement | null;
  mount(element: HTMLDivElement | null): void;
};
const Context = createContext<Host | null>(null);

export function EmailHost({
  memory,
  children,
  bound,
}: {
  memory: EmailMemory | undefined;
  children: ReactNode;
  bound?: BoundEmail | undefined;
}) {
  const [saved, setSaved] = useState(() =>
    bound && history.state?.homeEmail?.key === bound.key
      ? savedTurn.safeParse(history.state.homeEmail).data
      : undefined,
  );
  const [writing, open] = useState(!!saved);
  function save(receipt: SavedTurn) {
    setSaved(receipt);
    history.replaceState({ ...history.state, homeEmail: { key: bound?.key, ...receipt } }, "");
  }
  function toggle() {
    open(!writing);
  }
  const [mode, setMode] = useState<Mode>(memory?.mode ?? "Ask");
  useLayoutEffect(() => setMode(memory?.mode ?? "Ask"), [memory]);
  const [available, register] = useState(false);
  const [slot, mount] = useState<HTMLDivElement | null>(null);
  const choose = (next: Mode) => {
    if (memory) memory.mode = next;
    setMode(next);
  };
  const host = memory
    ? { bound, writing, toggle, saved, save, memory, mode, choose, available, register, slot, mount }
    : null;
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

export function useEmailEditor(editor: Editor | null, registerMode = true) {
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
    if (!registerMode || !bound || !register) return;
    register(true);
    return () => register(false);
  }, [registerMode, register, bound]);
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
    review,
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

function rewriteFailureMessage(error: unknown, weekly: boolean | undefined) {
  const detail = error instanceof Error ? error.message : "Doc couldn’t rewrite this draft.";
  return weekly && error instanceof RewriteRefusal ? `Review facts. ${detail}` : detail;
}

function EmailComposer({
  editor,
  memory,
  selection,
  block,
  stale,
  review,
  rewriteRequest,
  weekly,
}: {
  editor: Editor;
  memory: EmailMemory;
  selection: Passage;
  block: (value: boolean) => void;
  stale: boolean;
  review: (required: boolean) => void;
  rewriteRequest?: DocLinkRequest | undefined;
  weekly?: boolean | undefined;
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
        rewriteRequest,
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
        setProgress({ state: "error", message: rewriteFailureMessage(error, weekly) });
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

type ProposalCopy = {
  email: string;
  turnId: string;
  instruction: string;
  text: DraftText & { rewrite_id?: string | null };
  previous?: DraftText & { rewrite_id?: string | null };
};
type FirstReplyProps = {
  email: string;
  request: DocLinkRequest;
  disabled: boolean;
  openDraft: (id: string, unsaved?: DraftText) => Promise<void>;
};

export function EmailDraftFields({
  text,
  disabled,
  onChange,
  onSelect,
}: {
  text: DraftText;
  disabled: boolean;
  onChange: (field: keyof DraftText, value: string) => void;
  onSelect?: (field: HTMLTextAreaElement) => void;
}) {
  return (
    <>
      <label>
        Subject
        <input
          value={text.subject}
          disabled={disabled}
          onChange={(event) => onChange("subject", event.currentTarget.value)}
        />
      </label>
      <label>
        Message
        <textarea
          rows={5}
          value={text.body}
          disabled={disabled}
          onSelect={onSelect && ((event) => onSelect(event.currentTarget))}
          onChange={(event) => onChange("body", event.currentTarget.value)}
        />
      </label>
    </>
  );
}

export function FirstReply(props: FirstReplyProps) {
  const host = useComposer();
  const { email, request } = props;
  const [offer, setOffer] = useState<ReplyOffer>();
  const register = host?.register;
  useLayoutEffect(() => {
    const controller = new AbortController();
    void replyOffer(request, email, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setOffer(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOffer(undefined);
      });
    return () => controller.abort();
  }, [email, request]);
  useLayoutEffect(() => {
    if (!register || !offer) return;
    register(true);
    return () => register(false);
  }, [offer, register]);
  if (!host || !offer || host.mode !== "Email" || !host.slot) return null;
  return <ReplyEditor {...props} offer={offer} memory={host.memory} slot={host.slot} />;
}

function ReplyEditor({
  email,
  request,
  disabled,
  openDraft,
  offer,
  memory,
  slot,
}: FirstReplyProps & { offer: ReplyOffer; memory: EmailMemory; slot: HTMLDivElement }) {
  const [proposal, setProposal] = useState(memory.proposal?.email === email ? memory.proposal : undefined);
  const [instruction, setInstruction] = useState(memory.brief ?? "");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const saveKey = useRef<string | null>(null);
  const askKey = useRef<string | null>(null);
  const busy = disabled || saving || waiting;
  useLayoutEffect(() => () => pending.current?.abort(), []);
  function update(next?: ProposalCopy) {
    saveKey.current = null;
    if (next) memory.proposal = next;
    else delete memory.proposal;
    setProposal(next);
    setMessage("");
  }
  function cancel() {
    pending.current?.abort();
    pending.current = null;
    askKey.current = null;
    setWaiting(false);
    setMessage("");
  }
  function edit(value: string) {
    cancel();
    memory.brief = value;
    setInstruction(value);
  }
  async function write() {
    if (busy) return;
    const command = composition.safeParse({
      target: { kind: "email", workflow: "email_reply", id: email },
      instruction,
      idempotency_key: askKey.current ?? crypto.randomUUID(),
    }).data;
    if (!command) return;
    askKey.current = command.idempotency_key;
    const controller = new AbortController();
    pending.current = controller;
    setWaiting(true);
    setMessage("");
    try {
      const result = await writeEmail(request, command, controller.signal, () => {
        if (!pending.current) setMessage("Couldn’t confirm cancellation. Any reply stays private.");
      });
      if (controller.signal.aborted) return;
      askKey.current = null;
      if (result.kind === "clarification") {
        setMessage(result.text);
        return;
      }
      if (result.kind !== "reply") return;
      memory.submitted = instruction;
      memory.brief = "";
      setInstruction("");
      update({ email, instruction, turnId: result.turnId, text: { subject: result.subject, body: result.body } });
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof WritingChanged) askKey.current = null;
        setMessage(error instanceof WritingChanged ? error.message : "Couldn’t reach Doc. Try again.");
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setWaiting(false);
      }
    }
  }
  const editor = useEmailEditor(
    proposal
      ? {
          target: { kind: "proposal", turn_id: proposal.turnId },
          text: proposal.text,
          basis: proposal.turnId,
          disabled: busy,
          apply: ({ subject, body, rewrite_id }) =>
            update({ ...proposal, previous: proposal.text, text: { subject, body, rewrite_id } }),
          undo: proposal.previous
            ? () =>
                update({
                  email,
                  instruction: proposal.instruction,
                  turnId: proposal.turnId,
                  text: proposal.previous ?? proposal.text,
                })
            : undefined,
          refresh: async () => {
            update();
            edit(proposal.instruction);
          },
        }
      : null,
    false,
  );
  async function save() {
    if (busy || editor.blocked) return;
    setSaving(true);
    try {
      if (offer.draft_id) {
        await openDraft(offer.draft_id, proposal?.text);
        return;
      }
      if (!proposal) return;
      const idempotency_key = saveKey.current ?? crypto.randomUUID();
      saveKey.current = idempotency_key;
      const saved = await saveReply(request, proposal.turnId, { idempotency_key, edits: proposal.text });
      await openDraft(saved.id, saved.existing ? proposal.text : undefined);
      delete memory.proposal;
    } catch (error) {
      if (error instanceof WritingChanged) {
        editor.review(true);
        setMessage(error.message);
      } else setMessage("Couldn’t verify the draft. Try again.");
    } finally {
      setSaving(false);
    }
  }
  const overflow = [...instruction].length > 4000;
  return (
    <>
      <section className="home-first-reply" aria-label="Reply">
        <p>
          To {offer.sender} · CC {offer.cc}
        </p>
        <blockquote>{offer.ask}</blockquote>
        {proposal && (
          <EmailDraftFields
            text={proposal.text}
            disabled={saving}
            onSelect={editor.select}
            onChange={(field, value) => update({ ...proposal, text: { ...proposal.text, [field]: value } })}
          />
        )}
      </section>
      {editor.composer}
      {createPortal(
        <>
          {message && <p role="status">{message}</p>}
          {proposal || offer.draft_id ? (
            <div className="home-email-tools">
              <button
                type="button"
                className="v2-btn v2-btn--primary"
                disabled={
                  busy ||
                  editor.blocked ||
                  !!(proposal && (!proposal.text.body.trim() || !proposal.text.subject.trim()))
                }
                onClick={() => void save()}
              >
                {offer.draft_id ? "Open draft" : "Save draft"}
              </button>
              {proposal && (
                <button
                  type="button"
                  className="v2-btn v2-btn--quiet"
                  disabled={saving}
                  onClick={() => {
                    editor.review(false);
                    update();
                    edit(proposal.instruction);
                  }}
                >
                  Start over
                </button>
              )}
            </div>
          ) : (
            <form
              className="home-email"
              aria-label="Email"
              onSubmit={(e) => {
                e.preventDefault();
                void write();
              }}
            >
              <div className="v2-field home-ask-doc-box">
                <textarea
                  aria-label="Email instructions"
                  placeholder="What should the reply say?"
                  rows={2}
                  value={instruction}
                  onChange={(e) => edit(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="v2-btn v2-btn--secondary"
                  disabled={busy || overflow || !instruction.trim()}
                >
                  Write reply
                </button>
              </div>
              {overflow && <p role="alert">Use up to 4,000 characters.</p>}
              {waiting && (
                <div className="home-email-progress">
                  <span role="status">Writing reply</span>
                  <button type="button" className="v2-btn v2-btn--quiet" onClick={cancel}>
                    Cancel
                  </button>
                </div>
              )}
            </form>
          )}
        </>,
        slot,
      )}
    </>
  );
}

export function NewEmailAction() {
  const host = useComposer();
  if (!host?.bound) return null;
  return (
    <button type="button" className="v2-btn v2-btn--quiet home-write-email" onClick={host.toggle}>
      {host.writing ? "Back to move" : host.saved ? "Saved draft" : "Write email"}
    </button>
  );
}

export function NewEmail() {
  const host = useComposer();
  if (!host?.writing || !host.bound) return null;
  return (
    <div className="home-new-email">
      {host.saved ? (
        <SavedEmail bound={host.bound} receipt={host.saved} />
      ) : (
        <ComposeEmail bound={host.bound} save={host.save} />
      )}
    </div>
  );
}

function ComposeEmail({ bound: { request, record }, save }: { bound: BoundEmail; save: (receipt: SavedTurn) => void }) {
  const [offer, setOffer] = useState<Destinations | null>();
  const [chosen, choose] = useState("");
  const [brief, edit] = useState("");
  const [message, notice] = useState("");
  const [waiting, wait] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  const { kind, id } = record;
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readDestinations(request, { kind, id }, signal).then(
      (value) => {
        if (!signal.aborted) setOffer(value);
      },
      () => {
        if (!signal.aborted) setOffer(null);
      },
    );
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [request, kind, id]);
  if (offer === undefined) return <p role="status">Checking recipients…</p>;
  if (!offer?.recipients.length || !offer.cc)
    return <p role="status">Recipient or partner CC unavailable or on hold.</p>;
  const recipient = offer.recipients.length === 1 ? offer.recipients[0]?.address : chosen;
  function cancel() {
    pending.current?.abort();
    pending.current = null;
    key.current = null;
    wait(false);
    notice("");
  }
  async function submit() {
    if (pending.current) return;
    const command = composition.safeParse({
      target: { kind, id, recipient },
      idempotency_key: key.current ?? crypto.randomUUID(),
      instruction: brief,
    }).data;
    if (!command) return;
    key.current = command.idempotency_key;
    const controller = new AbortController();
    pending.current = controller;
    wait(true);
    notice("");
    try {
      const result = await writeEmail(request, command, controller.signal, () =>
        notice("Couldn’t confirm cancellation. Any saved draft stays private."),
      );
      if (controller.signal.aborted) return;
      key.current = null;
      if (result.kind === "new") save({ turnId: result.turnId, conversation_id: result.conversation_id });
      else if (result.kind === "clarification") notice(result.text);
    } catch (error) {
      if (!controller.signal.aborted)
        notice(
          error instanceof WritingChanged
            ? "Recipient or record changed. Reopen Write email to review."
            : "Couldn’t reach Doc. Try again.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        wait(false);
      }
    }
  }
  return (
    <form
      className="home-first-reply"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        To
        <select
          aria-label="Recipient"
          value={recipient}
          disabled={waiting}
          onChange={(e) => {
            cancel();
            choose(e.currentTarget.value);
          }}
        >
          {offer.recipients.length > 1 && <option value="">Choose a recipient</option>}
          {offer.recipients.map(({ name, address }) => (
            <option key={address} value={address}>
              {name} · {address}
            </option>
          ))}
        </select>
      </label>
      <p>CC {offer.cc}</p>
      <label>
        Email instructions
        <textarea
          rows={3}
          value={brief}
          onChange={(e) => {
            cancel();
            edit(e.currentTarget.value);
          }}
        />
      </label>
      {message && <p role="status">{message}</p>}
      {[...brief].length > 4000 && <p role="alert">Use up to 4,000 characters.</p>}
      <div className="home-email-tools">
        {waiting ? (
          <>
            <span role="status">Writing email…</span>
            <button type="button" className="v2-btn v2-btn--quiet" onClick={cancel}>
              Cancel
            </button>
          </>
        ) : (
          <button
            type="submit"
            className="v2-btn v2-btn--primary"
            disabled={!recipient || !brief.trim() || [...brief].length > 4000}
          >
            Create draft
          </button>
        )}
      </div>
    </form>
  );
}

function savedRequest(request: DocLinkRequest): EmailFetch {
  return async (path, schema, { signal, body }) => {
    const response = await request(path.startsWith("/api/") ? path : "/api/engine/doc" + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      cache: "no-store",
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new DocRequestFailed(response.status, readDraftJson(await response.text()));
    return schema.parse(await response.json());
  };
}
export function SavedEmail({
  bound: { actor, request, record },
  receipt,
  weekly,
  targetLabel,
  storage,
}: {
  bound: BoundEmail;
  receipt: SavedTurn;
  weekly?: WeeklyCardConfig | undefined;
  targetLabel?: string | undefined;
  storage?: ((field: "doc-email-action", id: string) => TextDraft) | undefined;
}) {
  const [current, setCurrent] = useState<{
    draft: EmailDraft;
    storage: (field: "doc-email-action", id: string) => TextDraft;
  } | null>();
  const { kind, id } = record;
  const weeklyAddress = weekly?.address.toLowerCase();
  const docFetch = useMemo(() => savedRequest(request), [request]);
  const polish = useMemo(
    () => (props: PolishProps) => <PolishEmail {...props} request={request} weekly={!!weekly} />,
    [request, weekly],
  );
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setCurrent(undefined);
    async function load() {
      await reopenEmail(request, receipt, { kind, id }, signal);
      const draft = await docFetch(`/email-drafts/${receipt.turnId}`, docEmailDraft, { signal });
      if (
        draft.unavailable ||
        draft.id !== receipt.turnId ||
        draft.conversation_id !== receipt.conversation_id ||
        draft.target_id !== id ||
        draft.target_kind !== kind ||
        (weeklyAddress !== undefined &&
          (draft.recipients.length !== 1 || draft.recipients[0]?.toLowerCase() !== weeklyAddress))
      )
        throw Error("Draft unavailable");
      const draftStorage: (field: "doc-email-action", name: string) => TextDraft =
        storage ??
        (await import(new URL("./ui-private-session.generated.js", import.meta.url).href).then(
          ({ privateTextDraft }) =>
            (field: "doc-email-action", name: string) =>
              privateTextDraft(window, actor, field, name),
        ));
      if (!signal.aborted) setCurrent({ draft, storage: draftStorage });
    }
    void load().catch(() => {
      if (!signal.aborted) setCurrent(null);
    });
    return () => controller.abort();
  }, [request, actor, docFetch, receipt, kind, id, weeklyAddress, storage]);
  const loaded =
    current && current.draft.id === receipt.turnId && current.draft.conversation_id === receipt.conversation_id
      ? current
      : undefined;
  if (!loaded)
    return (
      <p role="status">
        {current === null
          ? "This draft is unavailable. Check the private conversation."
          : weekly
            ? `Loading ${weekly.audienceLabel} draft…`
            : "Loading draft…"}
      </p>
    );
  return (
    <EmailDraftCard
      key={loaded.draft.id}
      draft={loaded.draft}
      storage={loaded.storage}
      disabled={false}
      docFetch={docFetch}
      polish={polish}
      weekly={weekly}
      targetLabel={targetLabel}
    />
  );
}
function PolishEmail({
  id,
  version,
  text,
  disabled,
  apply,
  undo,
  block,
  onStaleChange,
  refresh,
  request,
  weekly,
}: PolishProps & { request?: DocLinkRequest | undefined; weekly?: boolean | undefined }) {
  const [memory] = useState<EmailMemory>({});
  const [stale, review] = useState(false);
  useLayoutEffect(() => {
    onStaleChange?.(stale);
  }, [onStaleChange, stale]);
  return (
    <EmailComposer
      key={id}
      memory={memory}
      block={block}
      review={review}
      stale={stale}
      selection={undefined}
      rewriteRequest={request}
      weekly={weekly}
      editor={{
        target: { kind: "doc_email", draft_id: id, version },
        basis: JSON.stringify([id, version]),
        refresh,
        text,
        disabled,
        apply,
        undo,
      }}
    />
  );
}
