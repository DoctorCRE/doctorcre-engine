import { useLayoutEffect, useRef, useState } from "react";
import type { DraftRewriteTarget, DraftText } from "../../../shared/doc.ts";
import { requestRewrite } from "./draft-steering.ts";

type Props = {
  target: DraftRewriteTarget;
  text: DraftText;
  owner: object;
  apply: (next: DraftText) => void;
  undo?: (() => void) | undefined;
};

export function DraftSteering({ target, text, owner, apply, undo }: Props) {
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<(Pick<Props, "owner" | "text" | "target"> & { controller: AbortController }) | null>(null);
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
    active.current = { controller, owner, text, target };
    input.current?.focus();
    try {
      const next = await requestRewrite(target, text, instruction, controller.signal, (state) => {
        if (!controller.signal.aborted) setStatus(state === "queued" ? "Waiting for Doc" : "Rewriting");
      });
      if (!controller.signal.aborted) {
        setStatus("");
        apply(next);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setStatus(error instanceof Error ? error.message : "Doc couldn’t rewrite this draft.");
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
