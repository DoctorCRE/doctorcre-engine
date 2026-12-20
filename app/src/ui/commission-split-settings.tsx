import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  brokerageChoices,
  commissionSplitDraft,
  complement,
  nextSplit,
  type PartnerSplit,
  type SplitClient,
  type SplitDraft,
  splitSaveBody,
} from "./commission-split-model.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { nextIdempotencyKey, type PendingSaveKey } from "./settings-save.ts";

type Feedback = { kind: "idle" | "saving" | "saved" } | { kind: "error" | "reload"; message: string };
const volume = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function SplitCard({
  plan,
  partners,
  client,
  onSaved,
}: {
  plan: PartnerSplit;
  partners: PartnerSplit[];
  client: SplitClient;
  onSaved: (plan: PartnerSplit) => void;
}) {
  const [draft, setDraft] = useState(() => commissionSplitDraft(plan));
  const [feedback, setFeedback] = useState<Feedback>({ kind: "idle" });
  const pending = useRef<PendingSaveKey | null>(null);
  const changed = JSON.stringify(draft) !== JSON.stringify(commissionSplitDraft(plan));
  const locked = feedback.kind === "saving" || feedback.kind === "reload";
  const label = plan.user === "joe" ? "Joe" : "Dell";
  const selectedBrokerage = draft.brokerage === "new" ? null : draft.brokerage;
  const choices = brokerageChoices(partners, selectedBrokerage);

  function edit<K extends keyof SplitDraft>(field: K, value: SplitDraft[K]) {
    setDraft((draft) => ({ ...draft, [field]: value }));
    setFeedback({ kind: "idle" });
  }

  function decimalField(field: "partner" | "agent" | "graduate" | "threshold", before: string, after = "%") {
    const threshold = field === "threshold";
    return (
      <label className="commission-split-field">
        {before}
        <input
          aria-label={threshold ? "Closed volume threshold" : before}
          className={threshold ? "v2-field commission-split-threshold" : "v2-field"}
          inputMode="decimal"
          value={draft[field]}
          onChange={(event) => edit(field, event.target.value)}
        />
        {after}
      </label>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || locked) return;
    const other = partners.find((partner) => partner.user !== plan.user);
    const body = splitSaveBody(plan, other?.user, draft);
    if (typeof body === "string") {
      setFeedback({ kind: "error", message: body });
      return;
    }

    pending.current = nextIdempotencyKey(pending.current, JSON.stringify(body));
    setFeedback({ kind: "saving" });
    try {
      await client.saveCommissionSplits(plan.user, { ...body, idempotency_key: pending.current.key });
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 409) {
        setFeedback({
          kind: "reload",
          message: "Commission splits changed while you were editing. Reload Settings to see the current rules.",
        });
      } else {
        setFeedback({ kind: "error", message: "Couldn’t save commission splits. Try again." });
      }
      return;
    }

    pending.current = null;
    try {
      const { partners } = await client.commissionSplits();
      const saved = partners.find((partner) => partner.user === plan.user);
      if (!saved) throw new Error("Saved plan unavailable");
      onSaved(saved);
      setDraft(commissionSplitDraft(saved));
      setFeedback({ kind: "saved" });
    } catch {
      setFeedback({ kind: "reload", message: "Commission splits saved. Reload Settings to see the current rules." });
    }
  }

  return (
    <form className="commission-split-card" onSubmit={save} aria-labelledby={`commission-split-${plan.user}`}>
      <fieldset disabled={locked}>
        <legend id={`commission-split-${plan.user}`}>{label}</legend>
        <p className="setting-hint">
          Closed volume to date {volume.format(Number(plan.closed_volume))} · next deal at{" "}
          <span className="commission-split-rate">{nextSplit(plan.next_agent_share)}</span>
        </p>
        <label className="commission-split-brokerage">
          Brokerage
          <select
            className="v2-field"
            value={draft.brokerage === "new" ? "new" : (selectedBrokerage?.party_id ?? "")}
            onChange={(event) => {
              const { value } = event.target;
              edit("brokerage", value === "new" ? "new" : (choices.find(({ party_id }) => party_id === value) ?? null));
            }}
          >
            <option value="" disabled>
              Choose a brokerage
            </option>
            {choices.map(({ party_id, name }) => (
              <option key={party_id} value={party_id}>
                {name}
              </option>
            ))}
            <option value="new">Add a brokerage…</option>
          </select>
        </label>
        {draft.brokerage === "new" && (
          <label className="commission-split-brokerage">
            Brokerage name
            <input
              className="v2-field"
              value={draft.brokerageName}
              onChange={(event) => edit("brokerageName", event.target.value)}
            />
          </label>
        )}
        {decimalField("partner", "Partner gets")}
        <div className="commission-split-line">
          {decimalField("agent", "You")}
          <span> / brokerage {complement(draft.agent)}</span>
        </div>
        <div className="commission-split-line">
          {decimalField("graduate", "Graduates to")}
          {decimalField("threshold", "at $", "closed volume")}
        </div>
        {!draft.threshold.trim() && <p className="setting-hint">Threshold not set yet</p>}
        <div className="pref-act">
          <button className={`v2-btn v2-btn--${changed ? "primary" : "secondary"}`} disabled={!changed} type="submit">
            {feedback.kind === "saving" ? "Saving…" : "Save"}
          </button>
          {feedback.kind === "saved" && (
            <span className="setting-hint" role="status">
              Commission splits saved.
            </span>
          )}
        </div>
      </fieldset>
      {(feedback.kind === "reload" || feedback.kind === "error") && (
        <p className="caption pref-message" role="alert">
          {feedback.message}
        </p>
      )}
      {feedback.kind === "reload" && (
        <button className="v2-btn v2-btn--secondary" type="button" onClick={() => location.reload()}>
          Reload Settings
        </button>
      )}
    </form>
  );
}

function CommissionSplitSettings({ client }: { client: SplitClient }) {
  const [partners, setPartners] = useState<PartnerSplit[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    client.commissionSplits().then(
      ({ partners }) => {
        if (active) setPartners(partners);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client]);

  return (
    <section className="settings-group" aria-labelledby="commissionSplitsTitle">
      <h2 id="commissionSplitsTitle">Commission splits</h2>
      {!partners && (
        <p className="setting-hint" role="status">
          {failed ? "Couldn’t load commission splits." : "Reading commission splits…"}
        </p>
      )}
      <div className="commission-split-cards">
        {partners?.map((plan) => (
          <SplitCard
            key={plan.user}
            plan={plan}
            partners={partners}
            client={client}
            onSaved={(saved) =>
              setPartners(
                (current) => current?.map((partner) => (partner.user === saved.user ? saved : partner)) ?? null,
              )
            }
          />
        ))}
      </div>
    </section>
  );
}

export function mountCommissionSplitSettings(container: HTMLElement, client: SplitClient) {
  const root = createBoundedRoot(container, "commission-split-settings");
  root.render(<CommissionSplitSettings client={client} />);
  return () => root.unmount();
}
