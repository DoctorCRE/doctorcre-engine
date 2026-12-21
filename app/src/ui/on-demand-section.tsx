import { type ReactNode, useEffect, useRef, useState } from "react";

type Read<T> = { state: "closed" | "loading" | "failed" } | { state: "read"; value: T };

/** A folded Deal Plan section the Engine reads only when a partner opens it. */
export function OnDemandSection<T>({
  className,
  path,
  request,
  revision,
  summary,
  reading,
  failure,
  children,
}: {
  className: string;
  path: string;
  request: typeof fetch;
  /** The deal read the section belongs to. A newer read drops the section's copy. */
  revision: unknown;
  summary: (value: T | undefined) => ReactNode;
  reading: string;
  failure: string;
  children: (value: T) => ReactNode;
}) {
  const [read, setRead] = useState<Read<T>>({ state: "closed" });
  const details = useRef<HTMLDetailsElement>(null);
  const attempt = useRef(0);
  const shown = useRef(revision);
  async function load() {
    const mine = ++attempt.current;
    setRead({ state: "loading" });
    const failed: Read<T> = { state: "failed" };
    const next = await request(path, { signal: AbortSignal.timeout(15_000) })
      .then(
        async (response): Promise<Read<T>> => (response.ok ? { state: "read", value: await response.json() } : failed),
      )
      .catch(() => failed);
    if (mine === attempt.current) setRead(next);
  }
  useEffect(() => {
    if (shown.current === revision) return;
    shown.current = revision;
    attempt.current += 1;
    if (details.current?.open) void load();
    else setRead({ state: "closed" });
  });
  return (
    <details
      ref={details}
      className={className}
      onToggle={(event) => {
        if (event.currentTarget.open && (read.state === "closed" || read.state === "failed")) void load();
      }}
    >
      <summary>{summary(read.state === "read" ? read.value : undefined)}</summary>
      {read.state === "loading" && <p role="status">{reading}</p>}
      {read.state === "failed" && (
        <p role="alert">
          {failure}{" "}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {read.state === "read" && children(read.value)}
    </details>
  );
}
