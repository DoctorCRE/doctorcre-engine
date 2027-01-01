import { type FormEvent, useState } from "react";
import type {
  CommissionShareInput,
  CommissionShareKind,
  DealCommissionWrite,
  NextDealTimeline,
} from "../../../shared/deals.ts";
import { commissionCard, commissionSave, percentInput } from "./deal-commission.ts";
import { type Fold, FoldButton } from "./deal-rail-fold.tsx";

type Saved = NextDealTimeline["commission"];
type OutsideShare = CommissionShareInput & { id: string };
export type SaveCommission = (
  deal: string,
  body: DealCommissionWrite,
) => Promise<{ ok: true } | { ok: false; problem?: { error?: string; rule?: string } }>;

const percent = { type: "number", inputMode: "decimal", min: "0", step: "0.001" } as const;
const positivePercent = { ...percent, min: "0.001", max: "100" };
const dollars = { inputMode: "decimal", pattern: "[0-9]{1,12}([.][0-9]{1,2})?" } as const;
const outsideKinds: readonly { kind: CommissionShareKind; label: string }[] = [
  { kind: "referral", label: "Referral" },
  { kind: "brokerage", label: "Brokerage" },
  { kind: "other", label: "Other" },
];
const reloadFailed = "Commission changed. Reload failed. Open Edit details and select Refresh deal.";
const reloaded = "Commission changed. Review the latest values before editing again.";

export function DealCommission({
  deal,
  saved,
  parts,
  parties,
  save,
  fold,
}: {
  deal: string;
  saved: Saved;
  parts: NextDealTimeline["commission_split"];
  parties: readonly { party_id?: string; name?: string | null; actor?: string | null }[];
  save: SaveCommission | undefined;
  fold: Fold;
}) {
  const [draft, setDraft] = useState<Saved | undefined>();
  const [outside, setOutside] = useState<OutsideShare[]>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const card = commissionCard(saved, parts);
  const originalOutside = draft?.shares ?? [];
  const rows = outside ?? originalOutside.map((part) => ({ ...part, share: percentInput(part.share) }));
  const recipients = new Map<string, string>();
  for (const party of parties) {
    if (!party.actor && party.party_id && party.name) recipients.set(party.party_id, party.name);
  }
  for (const part of originalOutside) recipients.set(part.party_id, part.name);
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
    const result = await save(
      deal,
      commissionSave(
        draft,
        {
          gross: value("gross"),
          expected: value("expected"),
          feeRate: value("fee_rate"),
          partner: value("partner"),
          brokerage: value("brokerage"),
        },
        outside,
      ),
    );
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
          : result.problem?.rule === "commission_shares_within_whole"
            ? "Outside shares cannot exceed 100% of gross."
            : "Could not save commission. Check the amounts and try again.",
      );
    }
  }
  function editOutside(id: string, change: Partial<CommissionShareInput>) {
    setOutside(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  }
  return (
    <section className="dcc-panel dcc-fold dcc-commission" aria-labelledby="commission-heading">
      <div className="dcc-panel-head">
        <h2 id="commission-heading">
          <FoldButton fold={fold}>Commission</FoldButton>
        </h2>
        {!fold.open && <span className="dcc-caption">{card.basis}</span>}
        {save && (
          <button
            className="dcc-link"
            type="button"
            disabled={saving}
            onClick={() => {
              setNotice("");
              setOutside(undefined);
              setDraft(draft === undefined ? saved : undefined);
              if (!fold.open) fold.toggle();
            }}
          >
            {draft === undefined ? "Edit commission" : "Cancel"}
          </button>
        )}
      </div>
      <div className="dcc-fold-body" hidden={!fold.open}>
        <p className="dcc-strong">{card.basis}</p>
        {card.feeRate && <p>{card.feeRate}</p>}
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
                Fee rate (%)
                <input {...positivePercent} name="fee_rate" defaultValue={percentInput(draft?.fee_rate)} />
              </label>
              <label>
                Expected commission ($)
                <input {...dollars} name="expected" defaultValue={draft?.expected ?? ""} />
              </label>
              <p className="dcc-caption">
                Leave expected commission blank to calculate it from the fee rate and deal terms.
              </p>
              <label>
                Gross commission ($)
                <input {...dollars} name="gross" defaultValue={draft?.gross ?? ""} />
              </label>
              <fieldset>
                <legend>Outside shares</legend>
                {rows.map((row) => (
                  <div key={row.id}>
                    <label>
                      Recipient
                      <select
                        className="v2-field"
                        required
                        value={row.party_id}
                        onChange={(event) => editOutside(row.id, { party_id: event.target.value })}
                      >
                        <option value="">Choose a recipient</option>
                        {[...recipients].map(([id, name]) => (
                          <option value={id} key={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Kind
                      <select
                        className="v2-field"
                        value={row.kind}
                        onChange={(event) => {
                          const selected = outsideKinds.find(({ kind }) => kind === event.target.value);
                          if (selected) editOutside(row.id, { kind: selected.kind });
                        }}
                      >
                        {outsideKinds.map(({ kind, label }) => (
                          <option key={kind} value={kind}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Share (% of gross)
                      <input
                        {...positivePercent}
                        required
                        value={row.share}
                        onChange={(event) => editOutside(row.id, { share: event.target.value })}
                      />
                    </label>
                    <button
                      className="dcc-link"
                      type="button"
                      onClick={() => setOutside(rows.filter(({ id }) => id !== row.id))}
                    >
                      Remove share
                    </button>
                  </div>
                ))}
                {recipients.size === 0 && <p className="dcc-caption">Add a deal contact to choose a recipient.</p>}
                <button
                  className="dcc-link"
                  type="button"
                  disabled={recipients.size === 0}
                  onClick={() =>
                    setOutside([...rows, { id: crypto.randomUUID(), party_id: "", kind: "referral", share: "" }])
                  }
                >
                  Add outside share
                </button>
              </fieldset>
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
      </div>
    </section>
  );
}
