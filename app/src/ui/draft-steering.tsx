import { useLayoutEffect, useRef, useState } from "react";
import type { DraftRewriteTarget, DraftText } from "../../../shared/doc.ts";
import { RewriteRefusal, requestRewrite } from "./draft-steering.ts";

type Props = {
  target: DraftRewriteTarget;
  liveVersion: string | undefined;
  text: DraftText;
  owner: object;
  apply: (next: DraftText) => void;
  undo?: (() => void) | undefined;
};

export function DraftSteering({ target, liveVersion, text, owner, apply, undo }: Props) {
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<{ owner: object; signature: string; key: string } | null>(null);
  const active = useRef<
    (Pick<Props, "owner" | "text" | "target" | "liveVersion"> & { controller: AbortController }) | null
  >(null);
  function cancel() {
    active.current?.controller.abort();
    active.current = null;
    setStatus("");
  }
  // The card owns a partner-scoped edit store. Each keystroke replaces its edit object.
  useLayoutEffect(() => () => active.current?.controller.abort(), []);
  useLayoutEffect(() => {
    const request = active.current;
    if (
      request &&
      (request.owner !== owner ||
        request.liveVersion !== liveVersion ||
        request.text !== text ||
        request.target.draft_id !== target.draft_id ||
        request.target.version !== target.version)
    )
      cancel();
  });

  async function rewrite() {
    if (!instruction.trim()) return;
    cancel();
    const controller = new AbortController();
    active.current = { controller, owner, text, target, liveVersion };
    input.current?.focus();
    try {
      const intent = { target, subject: text.subject, body: text.body, instruction };
      const signature = JSON.stringify(intent);
      if (pending.current?.owner !== owner || pending.current.signature !== signature)
        pending.current = { owner, signature, key: crypto.randomUUID() };
      const request = { ...intent, idempotency_key: pending.current.key };
      const next = await requestRewrite(request, controller.signal, (state) => {
        if (!controller.signal.aborted) setStatus(state === "queued" ? "Waiting for Doc" : "Rewriting");
      });
      if (!controller.signal.aborted) {
        pending.current = null;
        setStatus("");
        apply(next);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof RewriteRefusal) pending.current = null;
        setStatus(error instanceof Error ? error.message : "Doc couldn’t rewrite this draft.");
      }
    } finally {
      if (active.current?.controller === controller) active.current = null;
    }
  }

  return (
    <div className="draft-steering">
      <label>
        Ask Doc to rewrite
        <input
          ref={input}
          type="text"
          value={instruction}
          maxLength={500}
          placeholder="Make it shorter"
          onChange={(event) => {
            cancel();
            setInstruction(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) void rewrite();
          }}
        />
      </label>
      <button type="button" disabled={!instruction.trim()} onClick={() => void rewrite()}>
        Rewrite
      </button>
      {undo && (
        <button
          type="button"
          onClick={() => {
            cancel();
            undo();
            input.current?.focus();
          }}
        >
          Undo rewrite
        </button>
      )}
      {status && <p role="status">{status}</p>}
    </div>
  );
}
