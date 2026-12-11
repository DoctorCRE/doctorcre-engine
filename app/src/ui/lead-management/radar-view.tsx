import { type FormEvent, useState } from "react";
import { emailCheckStatusSchema } from "../../../../shared/lead-management.ts";
import { emailLabels, type LeadClient, leadTime, useLeadMutation, useLeadRead } from "./client.ts";

const SOURCE_LABELS: Record<string, string> = {
  "nppes-weekly": "Weekly NPPES",
  "costar-lease-csv": "CoStar Lease CSV",
  "pecos-quarterly": "PECOS",
  "fl-doh-licensure": "FL DOH",
};

function CoStarUpload({ client, onImported }: { client: LeadClient; onImported: () => void }) {
  const [file, setFile] = useState<File>();
  const [message, setMessage] = useState("");
  const { busy, error, run } = useLeadMutation();
  function choose(next: File | undefined) {
    if (!next) return;
    setMessage(/\.csv$/i.test(next.name) ? "" : "Choose a CSV file.");
    setFile(/\.csv$/i.test(next.name) ? next : undefined);
  }
  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    void run(async () => {
      const receipt = await client.importCoStar(file);
      setMessage(`${receipt.items_new} added · ${receipt.items_updated} updated · ${receipt.signals_added} signals`);
      setFile(undefined);
    }, onImported);
  }
  return (
    <section className="lead-management-card">
      <h3>Import CoStar lease CSV</h3>
      <form className="lead-management-form" onSubmit={upload}>
        <label
          className="lead-management-drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            if (!busy) choose(event.dataTransfer.files[0]);
          }}
        >
          Drop a CSV here or choose a file
          <input
            type="file"
            accept=".csv,text/csv"
            className="v2-field"
            disabled={busy}
            onChange={(event) => {
              choose(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
        </label>
        {file && <p>{file.name}</p>}
        <button className="v2-btn v2-btn--primary" type="submit" disabled={!file || busy}>
          {busy ? "Importing…" : "Import CSV"}
        </button>
        {error && (
          <p role="alert" className="v2-field-error">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
      </form>
    </section>
  );
}

export function SourcesView({ client }: { client: LeadClient }) {
  const { state, refresh } = useLeadRead(client.sources);
  return (
    <>
      <div className="lead-management-section-head">
        <h2>Source health</h2>
        <button className="v2-btn v2-btn--quiet" type="button" onClick={refresh}>
          Refresh source health
        </button>
      </div>
      <CoStarUpload client={client} onImported={refresh} />
      {state.kind === "loading" && <p role="status">Loading source health…</p>}
      {state.kind === "error" && <p role="alert">{state.message}</p>}
      {state.kind === "ready" && (
        <>
          <div className="lead-management-grid">
            {state.data.sources.map((source) => (
              <section key={source.id} className="lead-management-card">
                <h3>{SOURCE_LABELS[source.id] ?? source.name}</h3>
                <span className="v2-tag" data-status={source.last_status === "ok" ? "ok" : undefined}>
                  {source.enabled ? (source.last_status ?? "Awaiting first run") : "Upcoming"}
                </span>
                {source.last_ok_at && <p>Last successful run {leadTime(source.last_ok_at)} CT</p>}
                {source.items_last_run !== null && <p>{source.items_last_run} records in latest run</p>}
              </section>
            ))}
          </div>
          <section className="lead-management-card">
            <h3>Email verification</h3>
            <dl className="lead-management-metrics">
              {emailCheckStatusSchema.options.map((status) => (
                <div key={status}>
                  <dt>{emailLabels[status]}</dt>
                  <dd>{state.data.email_checks[status] ?? 0}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="lead-management-card">
            <h3>Recent run receipts</h3>
            {state.data.runs.length ? (
              <ul className="lead-management-list">
                {state.data.runs.map((run) => (
                  <li key={run.id}>
                    <strong>{SOURCE_LABELS[run.source_id] ?? run.source_id}</strong>
                    <time dateTime={run.finished_at}>{leadTime(run.finished_at)} CT</time>
                    <p>
                      {run.items_new} added · {run.items_updated} updated · {run.signals_added} signals
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No runs recorded yet.</p>
            )}
          </section>
        </>
      )}
    </>
  );
}
