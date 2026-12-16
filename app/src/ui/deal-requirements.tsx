import { type FormEvent, useEffect, useId, useState } from "react";
import type { DealRequirements } from "../../../shared/deals.ts";
import { savePlanChange } from "./deal-plan-lengths.tsx";
import { readAppResponseJson, reportAppFailure } from "./failure-report.ts";

type Market = { market_id: string; name: string };

const fieldStyle = { minBlockSize: 44, inlineSize: "100%" };
const labelStyle = { display: "grid", gap: "var(--space-1)", minInlineSize: 0 };
const shortFields = {
  display: "grid",
  gap: "var(--space-2)",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 11rem), 1fr))",
};

const rangeError = "The maximum size must be at least the minimum size.";
const fieldErrors = new Map([
  ["min_sf", "Enter a positive minimum size in square feet."],
  ["max_sf", "Check the maximum size in square feet."],
  ["market_id", "Choose a market from the list."],
  ["max_rate_sf_yr", "Enter a rate of zero or more, with up to two decimal places."],
  ["target_move_in_on", "Enter a valid target move-in date."],
]);

async function refusalMessage(response: Response) {
  const refusal = await readAppResponseJson(response, "Could not read the requirements refusal.");
  if (refusal && typeof refusal === "object") {
    if ("rule" in refusal && refusal.rule === "deal_plan_date_workflow_todo")
      return "This deal’s workflow has no move-in date.";
    const field = "fields" in refusal && Array.isArray(refusal.fields) ? refusal.fields[0] : undefined;
    if (typeof field === "string") {
      const message = fieldErrors.get(field);
      if (message) return message;
    }
  }
  return "Could not save client requirements. Try again.";
}

export function DealRequirementsSection({
  deal,
  requirements,
  targetMoveIn,
  request,
  reload,
}: {
  deal: string;
  requirements?: DealRequirements | undefined;
  targetMoveIn: string | null | undefined;
  request: typeof fetch;
  reload: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [marketsFailed, setMarketsFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const errorId = useId();

  useEffect(() => {
    if (!open || markets) return;
    const controller = new AbortController();
    setMarketsFailed(false);
    void request("/api/engine/markets", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Markets unavailable");
        const choices: Market[] = await response.json();
        if (!controller.signal.aborted) setMarkets(choices);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          reportAppFailure("Could not load markets for client requirements.", error);
          setMarketsFailed(true);
        }
      });
    return () => controller.abort();
  }, [open, markets, request]);

  const currentMoveIn = requirements?.target_move_in_on ?? targetMoveIn ?? null;
  const currentMarket = requirements?.market_id ?? null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const value = (field: string) => String(data.get(field) ?? "").trim() || null;
    const number = (field: string) => (data.get(field) ? Number(data.get(field)) : null);
    const min_sf = number("min_sf");
    const max_sf = number("max_sf");
    setNotice("");
    setError("");
    if (min_sf !== null && max_sf !== null && max_sf < min_sf) {
      setError(rangeError);
      return;
    }

    const moveIn = value("target_move_in_on");
    const fields: Omit<DealRequirements, "name" | "target_move_in_on"> = {
      min_sf,
      max_sf,
      space_type: value("space_type"),
      market_id: markets ? value("market_id") : currentMarket,
      max_rate_sf_yr: number("max_rate_sf_yr"),
      must_haves: value("must_haves"),
    };
    const dateChanged = targetMoveIn !== undefined && moveIn !== currentMoveIn;
    if (!requirements && !dateChanged && Object.values(fields).every((item) => item === null)) {
      setError("Enter at least one client requirement.");
      return;
    }
    setSaving(true);
    try {
      const response = await savePlanChange(request, `deals/${deal}/requirements`, {
        ...fields,
        ...(dateChanged && { target_move_in_on: moveIn }),
      });
      if (!response.ok) {
        setError(await refusalMessage(response));
        return;
      }
      const refreshed = await reload().catch((error: unknown) => {
        reportAppFailure("Could not refresh the deal after saving client requirements.", error);
        return false;
      });
      setNotice(
        refreshed === false
          ? "Client requirements saved. Refresh the deal to see the latest values."
          : "Client requirements saved.",
      );
    } catch (error) {
      reportAppFailure("Could not save client requirements.", error);
      setError("Could not save client requirements. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="contract-review" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="v2-btn v2-btn--secondary" style={{ minBlockSize: 44 }}>
        {requirements ? "Client requirements" : "Add client requirements"}
      </summary>
      {open && (
        <form onSubmit={(event) => void save(event)} style={{ marginBlock: "var(--space-2)" }}>
          <fieldset disabled={saving} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
            <fieldset style={{ ...shortFields, border: 0, padding: 0, margin: "0 0 var(--space-2)", minInlineSize: 0 }}>
              <legend>Size range (sq ft)</legend>
              <label style={labelStyle}>
                Minimum sq ft
                <input
                  className="v2-field"
                  style={fieldStyle}
                  name="min_sf"
                  type="number"
                  min="0.1"
                  max="999999999.9"
                  step="0.1"
                  defaultValue={requirements?.min_sf ?? ""}
                />
              </label>
              <label style={labelStyle}>
                Maximum sq ft
                <input
                  className="v2-field"
                  style={fieldStyle}
                  name="max_sf"
                  type="number"
                  min="0.1"
                  max="999999999.9"
                  step="0.1"
                  defaultValue={requirements?.max_sf ?? ""}
                  aria-invalid={error === rangeError || undefined}
                  aria-describedby={error === rangeError ? errorId : undefined}
                />
              </label>
            </fieldset>
            <div style={shortFields}>
              <label style={labelStyle}>
                Space type
                <input
                  className="v2-field"
                  style={fieldStyle}
                  name="space_type"
                  defaultValue={requirements?.space_type ?? ""}
                />
              </label>
              <label style={labelStyle}>
                Market
                <select
                  className="v2-field"
                  style={fieldStyle}
                  name="market_id"
                  key={markets ? "ready" : "waiting"}
                  defaultValue={currentMarket ?? ""}
                  disabled={!markets}
                >
                  <option value="">Choose a market</option>
                  {currentMarket && !markets?.some(({ market_id }) => market_id === currentMarket) && (
                    <option value={currentMarket}>Saved market</option>
                  )}
                  {markets?.map(({ market_id, name }) => (
                    <option key={market_id} value={market_id}>
                      {name}
                    </option>
                  ))}
                </select>
                {!markets && <small>{marketsFailed ? "Could not load markets." : "Loading markets…"}</small>}
              </label>
              <label style={labelStyle}>
                Max rate / sq ft / yr
                <input
                  className="v2-field"
                  style={fieldStyle}
                  name="max_rate_sf_yr"
                  type="number"
                  min="0"
                  max="99999999.99"
                  step="0.01"
                  defaultValue={requirements?.max_rate_sf_yr ?? ""}
                />
              </label>
              {targetMoveIn !== undefined && (
                <label style={labelStyle}>
                  Target move-in
                  <input
                    className="v2-field"
                    style={fieldStyle}
                    name="target_move_in_on"
                    type="date"
                    defaultValue={currentMoveIn ?? ""}
                  />
                </label>
              )}
            </div>
            <label style={{ ...labelStyle, marginBlock: "var(--space-2)" }}>
              Must-haves
              <textarea
                className="v2-field"
                style={fieldStyle}
                name="must_haves"
                rows={2}
                defaultValue={requirements?.must_haves ?? ""}
              />
            </label>
            <button type="submit" className="v2-btn v2-btn--primary" style={{ minBlockSize: 44 }}>
              {saving ? "Saving…" : "Save client requirements"}
            </button>
          </fieldset>
          {error && (
            <p id={errorId} role="alert" className="v2-field-error">
              {error}
            </p>
          )}
          <div role="status">{notice}</div>
        </form>
      )}
    </details>
  );
}
