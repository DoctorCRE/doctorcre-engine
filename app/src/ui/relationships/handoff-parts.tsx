import { useEffect, useRef, useState } from "react";
import type { CommandBase, RefusalCode } from "../../../../shared/relationships-core-wire.ts";
import type { HandoffProps } from "./client.ts";
import { Block, Retry, refusedAs } from "./page-parts.tsx";

/** What a sheet says about one record, as a label and its value. */
export type Rows = Readonly<Record<string, string>>;
type Refresh = HandoffProps["refresh"];
type Versioned = { id: string; version: string };
type Failure<Facts> = { message: string; code: RefusalCode | null; from: Facts };

/**
 * One save at a time. Sending the same save again keeps its key, so it can only land once.
 * A refresh never moves an open sheet to other facts. A refusal does, once, with the change on screen.
 */
export function useSave<Facts extends Versioned>(latest: Facts, refresh: Refresh, onSaved: () => void) {
  const [facts, setFacts] = useState(latest);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failure<Facts> | null>(null);
  if (
    failed?.code &&
    failed.from === facts &&
    latest.id === facts.id &&
    JSON.stringify(latest) !== JSON.stringify(facts)
  )
    setFacts(latest);
  const attempt = useRef({ wanted: "", key: "" });
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const save = async <Command extends object>(
    command: Command,
    send: (body: Command & CommandBase) => Promise<unknown>,
  ) => {
    const body = { ...command, version: facts.version };
    const wanted = JSON.stringify(body);
    if (attempt.current.wanted !== wanted) attempt.current = { wanted, key: crypto.randomUUID() };
    setBusy(true);
    setFailed(null);
    try {
      await send({ ...body, idempotency_key: attempt.current.key });
      await refresh();
      if (open.current) onSaved();
    } catch (error) {
      setFailed({
        message: error instanceof Error ? error.message : String(error),
        code: refusedAs(error),
        from: facts,
      });
      await refresh();
    }
    setBusy(false);
  };
  return { facts, busy, failed, save };
}

export const Details = ({ rows }: { rows: Rows }) => (
  <div className="rmap-evidence-detail">
    <dl>
      {Object.entries(rows).flatMap(([label, value]) => [
        <dt key={label}>{label}</dt>,
        <dd key={`${label}:value`}>{value}</dd>,
      ])}
    </dl>
  </div>
);

/** Why the last save was refused and what changed since, then why nothing can be saved now. */
export function SaveNotes<Facts extends Versioned>({
  saving: { facts, busy, failed },
  rowsOf,
  off,
  refresh,
}: {
  saving: Pick<ReturnType<typeof useSave<Facts>>, "facts" | "busy" | "failed">;
  rowsOf: (facts: Facts) => Rows;
  off: string | null;
  refresh: Refresh;
}) {
  const before = failed && rowsOf(failed.from);
  const changed = before ? Object.entries(rowsOf(facts)).filter(([label, value]) => before[label] !== value) : [];
  return (
    <>
      {failed && (
        <Block state="refused" title={failed.message}>
          {changed.map(([label, value]) => (
            <p key={label}>
              <strong>Now</strong> {label}: {value}
            </p>
          ))}
        </Block>
      )}
      {off && !busy && (
        <div className="rmap-action">
          <p>{off}</p>
          {failed && <Retry onAgain={() => void refresh()} />}
        </div>
      )}
    </>
  );
}
