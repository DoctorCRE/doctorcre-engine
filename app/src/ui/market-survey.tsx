import { type FormEvent, useState } from "react";
import type { MarketSurvey, SurveyOption } from "../../../shared/market-survey.ts";
import type { DealDocPorts } from "./deal-command-center.tsx";
import type { CommandCenterInput } from "./deal-command-center-model.ts";

function description(row: SurveyOption) {
  return [
    row.address,
    row.suite && `Suite ${row.suite}`,
    row.area_sf && `${row.area_sf.toLocaleString("en-US")} SF`,
    row.rate_sf_yr !== null && `$${row.rate_sf_yr.toFixed(2)}/SF/yr`,
    row.available_on && `Available ${row.available_on}`,
    `Use ${row.use_restriction}`,
    row.preference && `Preferred date ${row.preference}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Options({ title, rows }: { title: string; rows: SurveyOption[] }) {
  return (
    <section>
      <strong>{title}</strong>
      {!rows.length && <p className="dcc-caption">None</p>}
      {rows.map((row) => (
        <div key={JSON.stringify([row.need_id, row.property_id, row.address, row.suite_id, row.suite])}>
          <p>
            {description(row)} {row.failed.length > 0 && ` · Outside requirements · ${row.failed.join(", ")}`}
            {row.unresolved.length > 0 && ` · Verify ${row.unresolved.join(", ")}`}
          </p>
          <p className="dcc-caption">
            {[
              row.need,
              row.source ?? "Linked inventory",
              row.checked_on,
              ...row.brokers.map((b) => `${b.name} (${b.source})`),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      ))}
    </section>
  );
}

export function DealSurvey({ input, request }: { input: CommandCenterInput; request: DealDocPorts["request"] }) {
  const [result, setResult] = useState<MarketSurvey | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function build(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get("listings");
    setResult(null);
    setBusy(true);
    setMessage("Checking listings…");
    try {
      const response = await request(`/api/engine/deals/${input.deal.id}/market-survey`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject_property_id: data.get("subject"),
          as_of: input.today,
          preferred_by: data.get("preferred") || undefined,
          file: file instanceof File && file.name ? { name: file.name, csv: await file.text() } : undefined,
        }),
      });
      if (response.status === 400) return setMessage("Check the CSV columns and dates.");
      if (!response.ok) throw new Error("Survey unavailable");
      setResult(await response.json());
      setMessage("");
    } catch {
      setMessage("Could not build the survey. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dcc-survey">
      <form
        onSubmit={build}
        onChange={() => {
          setResult(null);
          setMessage("");
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Property being priced
            <select name="subject" required defaultValue="">
              <option value="" disabled>
                Choose a property to exclude
              </option>
              {input.properties?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name ? `${p.name} · ${p.address}` : p.address}
                </option>
              ))}
            </select>
          </label>
          <label>
            Preferred availability
            <input name="preferred" type="date" />
          </label>
          <label>
            Approved listing CSV
            <input name="listings" type="file" accept=".csv" />
          </label>
          <button className="btn" disabled={busy} type="submit">
            {result ? "Refresh survey" : "Build survey"}
          </button>
        </fieldset>
        <p className="dcc-caption">
          Use these CSV columns. Address, Suite, Size, Rate, Rate basis (SF/year, SF/month or month), Available, Checked
          on, Use restriction (allowed or prohibited).
        </p>
      </form>
      <p role="status">{message}</p>
      {result && (
        <>
          <Options title={`Shortlist · ${result.as_of}`} rows={result.shortlist} />
          <Options title="Call a broker to verify" rows={result.verification_queue} />
          <Options title="Outside requirements" rows={result.rejected} />
        </>
      )}
    </div>
  );
}
