import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import type { TextDraft } from "./draft-edits.ts";
import {
  type DropCategory,
  dontFileReason,
  EMPTY_DROP_REASONS,
  homeDropReasons,
  parseDropReasons,
} from "./drop-reasons.ts";

async function readDropReasons(category: DropCategory): Promise<readonly string[]> {
  try {
    const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
    const response: Response = await sessionFetch(
      `/api/engine/home/drop-reasons?category=${encodeURIComponent(category)}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) return EMPTY_DROP_REASONS;
    return parseDropReasons(await response.json(), category);
  } catch {
    return EMPTY_DROP_REASONS;
  }
}

export function DropReason({
  title,
  heading = "Drop this card?",
  category = null,
  draft,
  cancel,
  confirm,
}: {
  title: string;
  heading?: string;
  category?: DropCategory | null;
  draft: TextDraft | undefined;
  cancel(): void;
  confirm(reason: string): void;
}) {
  const [reason, setReason] = useState(() => draft?.read() ?? "");
  const accept = (text: string) => {
    draft?.write("");
    confirm(text);
  };
  const { data: reasons = EMPTY_DROP_REASONS, isPending } = useQuery({
    queryKey: ["home-drop-reasons", category],
    queryFn: () => (category ? readDropReasons(category) : Promise.resolve(EMPTY_DROP_REASONS)),
    enabled: category !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const pending = category !== null && isPending;
  return (
    <dialog
      className="inbox-snooze drop-reason"
      aria-label="Drop with a reason"
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onClose={(event) => {
        if (event.currentTarget.returnValue === "drop" && reason.trim()) accept(reason.trim());
        else {
          draft?.write("");
          cancel();
        }
      }}
    >
      <h2>{heading}</h2>
      <p className="drop-reason-title">{title}</p>
      {reasons.length > 0 ? (
        <fieldset className="drop-chips">
          <legend className="sr-only">Common reasons</legend>
          {reasons.map((choice) => (
            <button key={choice} type="button" className="drop-chip" onClick={() => accept(choice)}>
              {choice}
            </button>
          ))}
        </fieldset>
      ) : (
        pending && <div className="drop-chips" aria-hidden="true" />
      )}
      <form method="dialog">
        <label>
          Reason for dropping
          <textarea
            autoFocus
            maxLength={500}
            value={reason}
            onChange={(event) => {
              const text = event.currentTarget.value;
              setReason(text);
              draft?.write(text, { evictOnFailure: true });
            }}
          />
        </label>
        <div className="drop-reason-actions">
          <button type="submit" value="drop" disabled={!reason.trim()}>
            Drop
          </button>
          <button type="submit" value="cancel">
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

const rememberLabels: Record<DocExclusionTarget["scope"], (target: DocExclusionTarget) => string> = {
  sender_email: ({ match_value }) => `Mail from ${match_value}`,
  sender_domain: ({ match_value }) => `Anyone at ${match_value}`,
  deal: ({ label, match_value }) => `Deal: ${label ?? match_value}`,
  work_kind: ({ label, match_value }) => label ?? match_value,
};

const rememberKey = ({ scope, match_value }: DocExclusionTarget) => `${scope}:${match_value}`;
export const notMineReason = "Not mine";

export function HomeDropActions({
  category,
  draft,
  disabled,
  count,
  drop,
  remember = [],
  skipFiling,
  vendorOnly = false,
  filingReady = true,
}: {
  category: DropCategory | null;
  draft: TextDraft | undefined;
  disabled: boolean;
  count: string;
  drop(reason: string, remember?: DocExclusionTarget): void;
  remember?: readonly DocExclusionTarget[];
  skipFiling?: () => void;
  vendorOnly?: boolean;
  filingReady?: boolean;
}) {
  const [reason, setReason] = useState(() => draft?.read() ?? "");
  const [other, setOther] = useState(Boolean(reason));
  const [remembered, setRemembered] = useState<string | null>(null);
  const target = remember.find((choice) => rememberKey(choice) === remembered) ?? remember[0];
  // The first choice shown stays the default when the opened review adds a sender later.
  useEffect(() => {
    if (remembered === null && target) setRemembered(rememberKey(target));
  }, [remembered, target]);
  const otherButton = useRef<HTMLButtonElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (other) reasonField.current?.focus();
  }, [other]);
  const { data: learned = EMPTY_DROP_REASONS } = useQuery({
    queryKey: ["home-drop-reasons", category],
    queryFn: () => (category ? readDropReasons(category) : Promise.resolve(EMPTY_DROP_REASONS)),
    enabled: category !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  return (
    <form
      className="home-drop-actions"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) drop(other ? reason.trim() : "");
      }}
    >
      <fieldset className="home-drop-chips">
        <legend className="sr-only">Drop reasons</legend>
        {homeDropReasons(category, learned).map((choice) => {
          const declineFiling = choice === dontFileReason ? skipFiling : undefined;
          return (
            <button
              className="drop-chip"
              type="button"
              key={choice}
              disabled={disabled || Boolean(declineFiling && !filingReady)}
              onClick={() => (declineFiling ? declineFiling() : drop(choice))}
            >
              {choice === dontFileReason && vendorOnly ? "Don’t file" : choice}
            </button>
          );
        })}
        <button
          ref={otherButton}
          className="drop-chip"
          type="button"
          disabled={disabled}
          aria-expanded={other}
          onClick={() => setOther(true)}
        >
          Other…
        </button>
      </fieldset>
      {other && (
        <input
          ref={reasonField}
          aria-label="Reason for dropping"
          placeholder="Reason (optional)"
          maxLength={500}
          disabled={disabled}
          value={reason}
          onChange={(event) => {
            setReason(event.currentTarget.value);
            draft?.write(event.currentTarget.value, { evictOnFailure: true });
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setReason("");
            draft?.write("");
            setOther(false);
            otherButton.current?.focus();
          }}
        />
      )}
      {target && (
        <span className="home-drop-remember">
          {remember.length > 1 ? (
            <select
              aria-label="Remember"
              value={rememberKey(target)}
              disabled={disabled}
              onChange={(event) => setRemembered(event.currentTarget.value)}
            >
              {remember.map((choice) => (
                <option key={rememberKey(choice)} value={rememberKey(choice)}>
                  {rememberLabels[choice.scope](choice)}
                </option>
              ))}
            </select>
          ) : (
            <span>{rememberLabels[target.scope](target)}</span>
          )}
          <button className="drop-chip" type="button" disabled={disabled} onClick={() => drop(notMineReason, target)}>
            Not mine, remember this
          </button>
        </span>
      )}
      {count && <span className="home-drop-count">{count}</span>}
      <button className="v2-btn v2-btn--secondary" type="submit" disabled={disabled}>
        Drop card
      </button>
    </form>
  );
}
