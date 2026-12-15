import { type FormEvent, useState } from "react";
import type { NextDealTimeline } from "../../../shared/deals.ts";
import { commissionCard, commissionSave } from "./deal-commission.ts";

type Saved = NextDealTimeline["commission"];
export type SaveCommission = (
  deal: string,
  body: NonNullable<Saved>,
) => Promise<{ ok: true } | { ok: false; problem?: { error?: string; rule?: string } }>;

const percent = { type: "number", inputMode: "decimal", min: "0", step: "0.001" } as const;
const reloadFailed = "Commission changed. Reload failed. Open Edit details and select Refresh deal.";
const reloaded = "Commission changed. Review the latest values before editing again.";

export function DealCommission({
  deal,
  saved,
  parts,
  save,
}: {
  deal: string;
  saved: Saved;
  parts: NextDealTimeline["commission_split"];
  save: SaveCommission | undefined;
}) {
  const [draft, setDraft] = useState<Saved | undefined>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const card = commissionCard(saved, parts);
  if (notice === reloadFailed && draft?.base_version !== saved?.base_version) {
    setDraft(undefined);
    setNotice(reloaded);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!save || draft === undefined) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "");
    setSaving(true);
    setNotice("Saving commission…");
    const result = await save(deal, commissionSave(draft, value("gross"), value("partner"), value("brokerage")));
    setSaving(false);
    if (result.ok || result.problem?.error === "version_conflict") {
      setDraft(undefined);
      setNotice(result.ok ? "Commission saved." : reloaded);
    } else if (result.problem?.error === "conflict_reload_failed") {
      setNotice(reloadFailed);
    } else {
      setNotice(
        result.problem?.rule === "commission_payments_within_gross"
          ? "Gross must cover the recorded installments."
          : "Could not save commission. Check the amounts and try again.",
      );
    }
  }
  return (
    <section className="dcc-panel dcc-commission" aria-labelledby="commission-heading">
      <div className="dcc-panel-head">
        <h2 id="commission-heading">Commission</h2>
        {save && (
          <button
            className="dcc-link"
            type="button"
            disabled={saving}
            onClick={() => {
              setNotice("");
              setDraft(draft === undefined ? saved : undefined);
            }}
          >
            {draft === undefined ? "Edit commission" : "Cancel"}
          </button>
        )}
      </div>
      <p className="dcc-strong">{card.basis}</p>
      {card.warning && <p>{card.warning}</p>}
      {card.rows.length > 0 && (
        <ul>
          {card.rows.map((row) => (
            <li key={row.key}>
              <span>{row.name}</span>
              <span>{row.percent}</span>
              <strong>{row.amount}</strong>
            </li>
          ))}
        </ul>
      )}
      {save && draft !== undefined && (
        <form onSubmit={submit}>
          <fieldset disabled={saving}>
            <label>
              Gross commission ($)
              <input
                name="gross"
                inputMode="decimal"
                pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                defaultValue={draft?.gross ?? ""}
              />
            </label>
            <details>
              <summary>This deal only</summary>
              <p className="dcc-caption">Leave blank to use the usual split.</p>
              <label>
                Partner share (% of gross)
                <input {...percent} name="partner" max="100" defaultValue={card.partner} />
              </label>
              <label>
                Brokerage share (% of remainder)
                <input {...percent} name="brokerage" max="99.999" defaultValue={card.brokerage} />
              </label>
            </details>
            <button type="submit" className="btn">
              Save commission
            </button>
          </fieldset>
        </form>
      )}
      <p role="status" className="dcc-caption">
        {notice}
      </p>
    </section>
  );
}
