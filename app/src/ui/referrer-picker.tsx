import { useEffect, useId, useRef, useState } from "react";
import { createBoundedRoot } from "./error-boundary";
import type { ProspectClient } from "./js/live-client";
import { type Match, searchParties } from "./party-search";

export type Referrer = { id: string; name: string };

type Props = {
  request: ProspectClient["prospectRequest"];
  value: Referrer | null;
  change: (referrer: Referrer | null) => void;
  exclude?: string | undefined;
  disabled?: boolean | undefined;
};

export function ReferrerPicker({ request, value, change, exclude, disabled }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [message, setMessage] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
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

  function choose(referrer: Referrer | null) {
    moveFocus.current = true;
    setQuery("");
    setMatches([]);
    setMessage("");
    change(referrer);
  }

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

export function mountReferrerPicker(host: HTMLElement, props: Omit<Props, "value" | "change">) {
  const root = createBoundedRoot(host, "referrer-picker");
  return {
    show(value: Referrer | null, change: Props["change"]) {
      root.render(<ReferrerPicker {...props} value={value} change={change} />);
    },
    hide() {
      root.render(null);
    },
    close() {
      root.unmount();
    },
  };
}
