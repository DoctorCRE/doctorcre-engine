import { useLayoutEffect, useRef, useState } from "react";
import type { AttributedDraft, DraftRewriteTarget, DraftText } from "../../../shared/doc.ts";
import { RewriteRefusal, requestRewrite } from "./draft-steering.ts";

type Props = {
  target: DraftRewriteTarget;
  liveVersion: string | undefined;
  text: DraftText;
  owner: object;
  disabled?: boolean;
  apply: (next: AttributedDraft) => void;
  undo?: (() => void) | undefined;
};

export function DraftSteering({ target, liveVersion, text, owner, disabled, apply, undo }: Props) {
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<{ owner: object; signature: string; key: string } | null>(null);
  const active = useRef<
    (Pick<Props, "owner" | "text" | "liveVersion"> & { controller: AbortController; targetKey: string }) | null
  >(null);
  const targetKey = JSON.stringify(target);
  function cancel() {
    active.current?.controller.abort();
    active.current = null;
    setStatus("");
  }
  useLayoutEffect(() => () => active.current?.controller.abort(), []);
  useLayoutEffect(() => {
    const request = active.current;
    if (
      request &&
      (disabled ||
        request.owner !== owner ||
        request.liveVersion !== liveVersion ||
        request.text !== text ||
        request.targetKey !== targetKey)
    )
      cancel();
  });

  async function rewrite() {
    if (disabled || !instruction.trim()) return;
    cancel();
    const controller = new AbortController();
    active.current = { controller, owner, text, targetKey, liveVersion };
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
          className="v2-field"
          type="text"
          value={instruction}
          maxLength={500}
          disabled={disabled}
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
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        disabled={disabled || !instruction.trim()}
        onClick={() => void rewrite()}
      >
        Rewrite
      </button>
      {undo && (
        <button
          type="button"
          className="v2-btn v2-btn--quiet"
          disabled={disabled}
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
