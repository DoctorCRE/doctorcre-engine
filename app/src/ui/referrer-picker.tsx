import { useEffect, useId, useRef, useState } from "react";
import { createBoundedRoot } from "./error-boundary.tsx";
import type { ProspectClient } from "./js/live-client.ts";
import { formatCalendarDate } from "./js/visual-system.ts";
import { type Match, searchParties } from "./party-search.ts";

export type Referrer = { id: string; name: string };

// A referrer belongs to the party it was chosen for, so choosing another party drops it, even on coming back.
export function useReferrerOf(subjectId: string | undefined) {
  const [choice, setChoice] = useState<{ subjectId: string | undefined; referrer: Referrer | null }>({
    subjectId,
    referrer: null,
  });
  if (choice.subjectId !== subjectId) setChoice({ subjectId, referrer: null });
  return [choice.referrer, (referrer: Referrer | null) => setChoice({ subjectId, referrer })] as const;
}

type Suggestion = {
  party_id: string;
  name: string;
  basis: "introduction" | "email";
  email_subject: string | null;
  happened_on: string | null;
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
const textOrNull = (value: unknown) => value === null || typeof value === "string";

function isSuggestion(value: unknown): value is Suggestion {
  return (
    object(value) &&
    typeof value.party_id === "string" &&
    typeof value.name === "string" &&
    (value.basis === "introduction" || value.basis === "email") &&
    textOrNull(value.email_subject) &&
    textOrNull(value.happened_on)
  );
}

const suggestionOf = (data: unknown) => (object(data) && isSuggestion(data.suggestion) ? data.suggestion : null);

function evidence({ name, basis, email_subject, happened_on }: Suggestion) {
  const day = happened_on && formatCalendarDate(happened_on);
  const subject = email_subject && `“${email_subject}”`;
  return [basis === "email" ? `From email: ${name}` : `Recorded introduction: ${name}`, subject, day]
    .filter(Boolean)
    .join(" · ");
}

type Props = {
  request: ProspectClient["prospectRequest"];
  value: Referrer | null;
  change: (referrer: Referrer | null) => void;
  exclude?: string | undefined;
  disabled?: boolean | undefined;
  // The party being referred, whose recorded introductions and email trail suggest a referrer.
  subjectId?: string | undefined;
  // Show only a suggestion, and nothing when there is none.
  suggestOnly?: boolean | undefined;
};

export function ReferrerPicker({ request, value, change, exclude, disabled, subjectId, suggestOnly }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [message, setMessage] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const [suggested, setSuggested] = useState<{ subjectId: string; suggestion: Suggestion | null }>();
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (value ? clearButton : searchInput).current?.focus();
  }, [value]);
  useEffect(() => {
    const term = query.trim();
    if (!term || value) return;
    const controller = new AbortController();
    void searchParties(request, term, controller.signal, "all")
      .then((parties) => {
        if (controller.signal.aborted) return;
        const options = parties.filter((party) => party.id !== exclude);
        setMatches(options);
        setMessage(options.length ? "" : "No matching people or companies.");
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage("Couldn't search for a referrer. Try again.");
      });
    return () => controller.abort();
  }, [query, request, exclude, value]);

  useEffect(() => {
    if (!subjectId) return;
    const controller = new AbortController();
    const answer = (suggestion: Suggestion | null) => {
      if (!controller.signal.aborted) setSuggested({ subjectId, suggestion });
    };
    void request(`/api/engine/parties/${encodeURIComponent(subjectId)}/referrer-suggestion`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then(
        (data: unknown) => answer(suggestionOf(data)),
        () => answer(null),
      );
    return () => controller.abort();
  }, [request, subjectId]);
  // An answer for an earlier party never shows for this one.
  const suggestion = suggested && suggested.subjectId === subjectId ? suggested.suggestion : null;

  function choose(referrer: Referrer | null) {
    moveFocus.current = true;
    setQuery("");
    setMatches([]);
    setMessage("");
    change(referrer);
  }

  const suggestionRow = suggestion && (
    <div className="chip-bar referrer-suggestion">
      <span className="chip-label">{evidence(suggestion)}</span>
      <button
        type="button"
        className="btn"
        aria-label={`Use ${suggestion.name} as referrer`}
        disabled={disabled}
        onClick={() => choose({ id: suggestion.party_id, name: suggestion.name })}
      >
        Use
      </button>
    </div>
  );

  if (suggestOnly)
    return (
      suggestionRow && (
        <>
          <span className="chip-label">Who referred them?</span>
          {suggestionRow}
        </>
      )
    );

  return (
    <>
      {value ? (
        <>
          <span className="chip-label">Who referred them?</span>
          <div className="chip-bar">
            <span className="chip referrer-chip">{value.name}</span>
            <button type="button" className="btn" ref={clearButton} disabled={disabled} onClick={() => choose(null)}>
              Clear
            </button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor={id}>Who referred them?</label>
          <input
            id={id}
            type="search"
            autoComplete="off"
            maxLength={100}
            placeholder="Search people and companies"
            ref={searchInput}
            value={query}
            disabled={disabled}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setMatches([]);
              setMessage("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
            }}
          />
          {suggestionRow}
          <span role="status">{message}</span>
          {matches.length > 0 && (
            <ul className="party-candidates" aria-label="Matching referrers">
              {matches.map(({ id, display_name }) => (
                <li key={id}>
                  <button
                    className="btn"
                    type="button"
                    disabled={disabled}
                    onClick={() => choose({ id, name: display_name })}
                  >
                    {display_name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

export function mountReferrerPicker(host: HTMLElement, props: Omit<Props, "value" | "change" | "suggestOnly">) {
  const root = createBoundedRoot(host, "referrer-picker");
  return {
    show(value: Referrer | null, change: Props["change"], suggestOnly = false) {
      root.render(<ReferrerPicker {...props} value={value} change={change} suggestOnly={suggestOnly} />);
    },
    hide() {
      root.render(null);
    },
    close() {
      root.unmount();
    },
  };
}
