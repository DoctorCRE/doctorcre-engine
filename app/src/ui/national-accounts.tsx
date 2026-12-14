import { useEffect, useEffectEvent, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  BRAND_PROGRAM_CHECKS,
  brandUpdate,
  type DealCohort,
  type NationalAccountRollup,
  territoryConflict,
} from "../../../shared/national-accounts.ts";
import { capitalize, shortDay } from "../../../shared/plain-activity.ts";

z.config({ jitless: true });

const text = z.string();
const rollupAnswer = z.object({
  on: text,
  name: text,
  locations: z.array(
    z.object({
      location_id: text,
      name: text,
      member_since: text,
      deals: z.array(
        z.object({
          deal_id: text,
          name: text,
          owner: text,
          referred_on: text,
          phase: text.nullable(),
          phase_label: text.nullable(),
          cohort: z.enum(["open", "closed_won", "lost"]),
          missing: z.array(z.object({ todo_key: text, label: text })),
          files: z.array(text),
        }),
      ),
    }),
  ),
  territory_overlaps: z.array(z.object({ market_id: text, market: text, location_ids: z.array(text) })),
}) satisfies z.ZodType<NationalAccountRollup>;

export interface AccountRollupProps {
  accountId: string;
  // An engine read by path, such as national-accounts/<id>/rollup?on=2026-01-01.
  read: (path: string, signal: AbortSignal) => Promise<unknown>;
}
type Read = { state: "loading" } | { state: "failed" } | { state: "ready"; rollup: NationalAccountRollup };
type Copy = "idle" | "copied" | "failed";

const CLOSED: Record<Exclude<DealCohort, "open">, string> = { closed_won: "Closed", lost: "Did not move forward" };
const COPY_STATUS: Record<Copy, string> = {
  idle: "",
  copied: "Brand update copied.",
  failed: "Couldn't copy. Open the preview and select the text.",
};

// A new request object reads again, so Try again repeats the same day.
type Request = { on: string | null };

function useRollup({ accountId, read }: AccountRollupProps, request: Request) {
  const [answer, setAnswer] = useState<Read>({ state: "loading" });
  const readEngine = useEffectEvent(read);
  useEffect(() => {
    const controller = new AbortController();
    const { on } = request;
    const query = new URLSearchParams({ checks: BRAND_PROGRAM_CHECKS.join(","), ...(on && { on }) });
    readEngine(`national-accounts/${encodeURIComponent(accountId)}/rollup?${query}`, controller.signal)
      .then((body) => rollupAnswer.parse(body))
      .then(
        (rollup) => controller.signal.aborted || setAnswer({ state: "ready", rollup }),
        () => controller.signal.aborted || setAnswer({ state: "failed" }),
      );
    return () => controller.abort();
  }, [accountId, request]);
  return answer;
}

function Deal({ deal }: { deal: NationalAccountRollup["locations"][number]["deals"][number] }) {
  const state = deal.cohort === "open" ? (deal.phase_label ?? "In progress") : CLOSED[deal.cohort];
  return (
    <li className="account-rollup-deal">
      <a href={`/deals?deal=${encodeURIComponent(deal.deal_id)}`}>{deal.name}</a>
      <span>{state}</span>
      <span className="account-rollup-owner">{capitalize(deal.owner)}</span>
      {deal.cohort === "open" && deal.missing.length > 0 && (
        <p className="account-rollup-missing">Still needed: {deal.missing.map((step) => step.label).join(", ")}</p>
      )}
    </li>
  );
}

function Rollup({ rollup, choose }: { rollup: NationalAccountRollup; choose: (on: string | null) => void }) {
  const [copy, setCopy] = useState<Copy>("idle");
  const draft = brandUpdate(rollup);
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }
  return (
    <>
      <header className="account-rollup-head">
        <h3>
          Locations <small>{rollup.locations.length}</small>
        </h3>
        <label>
          As of <input type="date" value={rollup.on} onChange={(event) => choose(event.currentTarget.value || null)} />
        </label>
        <button type="button" className="btn" onClick={copyDraft}>
          Copy brand update
        </button>
      </header>
      <p className="account-rollup-status" role="status">
        {COPY_STATUS[copy]}
      </p>
      {rollup.territory_overlaps.length > 0 && (
        <ul className="account-rollup-flags" aria-label="Duplicate territory">
          {rollup.territory_overlaps.map((overlap) => (
            <li key={overlap.market_id}>Duplicate territory: {territoryConflict(overlap, rollup.locations)}</li>
          ))}
        </ul>
      )}
      <ul className="account-rollup-locations">
        {rollup.locations.map((place) => (
          <li key={place.location_id}>
            <h4>{place.name}</h4>
            <span className="account-rollup-since">Location since {shortDay(place.member_since, rollup.on)}</span>
            {place.deals.length ? (
              <ul>
                {place.deals.map((deal) => (
                  <Deal key={deal.deal_id} deal={deal} />
                ))}
              </ul>
            ) : (
              <p className="account-rollup-empty">No deals yet.</p>
            )}
          </li>
        ))}
      </ul>
      <details className="account-rollup-draft">
        <summary>Preview brand update</summary>
        <pre>{draft}</pre>
      </details>
    </>
  );
}

function AccountRollup(props: AccountRollupProps) {
  const [request, setRequest] = useState<Request>({ on: null });
  const answer = useRollup(props, request);
  return (
    <section className="account-rollup" aria-label="Locations and brand update">
      <link rel="stylesheet" href="/css/national-accounts.css" />
      {answer.state === "ready" && <Rollup rollup={answer.rollup} choose={(on) => setRequest({ on })} />}
      {answer.state === "failed" && (
        <p className="record-note">
          Couldn't load locations.{" "}
          <button type="button" className="btn" onClick={() => setRequest({ ...request })}>
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

export function mountNationalAccountRollup(host: HTMLElement, props: AccountRollupProps) {
  const root = createRoot(host);
  const render = (next: AccountRollupProps) =>
    flushSync(() => root.render(<AccountRollup key={next.accountId} {...next} />));
  render(props);
  return { update: render, dispose: () => flushSync(() => root.unmount()) };
}
