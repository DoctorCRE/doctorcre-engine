import { type FormEvent, useState } from "react";
import {
  emailCheckStatusSchema,
  emailLabels,
  type LeadClient,
  leadTime,
  useLeadMutation,
  useLeadRead,
  verifierLabel,
} from "./client.ts";

const sourceDetails = new Map([
  ["nppes-weekly", { name: "Weekly NPPES", cadence: "Weekly" }],
  ["costar-lease-csv", { name: "CoStar Lease CSV", cadence: "Drop-in" }],
  ["pecos-quarterly", { name: "Medicare Enrollment", cadence: "Quarterly" }],
  ["sunbiz-fl-daily", { name: "Sunbiz Formations", cadence: "Daily" }],
  ["fl-doh-licensure", { name: "Florida Licensure", cadence: "Drop-in" }],
  ["practice-website", { name: "Practice Website Check", cadence: "Daily" }],
]);
const sourceStatus = new Map([
  ["ok", "Up to date"],
  ["failed", "Last run failed"],
  ["returned_nothing", "Returned nothing"],
  ["skipped", "Last run skipped"],
]);

function SourceUpload({
  title,
  florida = false,
  uploadFile,
  onImported,
}: {
  title: string;
  florida?: boolean;
  uploadFile: (file: File) => Promise<string>;
  onImported: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [message, setMessage] = useState("");
  const { busy, error, run } = useLeadMutation();
  const fileType = florida ? "CSV or TSV" : "CSV";
  function choose(next: File | undefined) {
    if (!next) return;
    const valid = /\.csv$/i.test(next.name) || (florida && /\.tsv$/i.test(next.name));
    setMessage(valid ? "" : `Choose a ${fileType} file.`);
    setFile(valid ? next : undefined);
  }
  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    setMessage("");
    void run(async () => {
      setMessage(await uploadFile(file));
      setFile(undefined);
    }, onImported);
  }
  return (
    <section className="lead-management-card">
      <h3>{title}</h3>
      <form className="lead-management-form" onSubmit={upload}>
        <label
          className="lead-management-drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            if (!busy) choose(event.dataTransfer.files[0]);
          }}
        >
          Drop a {fileType} here or choose a file
          <input
            type="file"
            aria-label={title}
            accept={florida ? ".csv,.tsv,text/csv,text/tab-separated-values" : ".csv,text/csv"}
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
          {busy ? "Importing…" : florida ? "Import licensure file" : "Import CSV"}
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
      <div className="lead-management-grid">
        <SourceUpload
          title="Import CoStar lease CSV"
          uploadFile={async (file) => {
            const receipt = await client.importCoStar(file);
            return `${receipt.items_new} added · ${receipt.items_updated} updated · ${receipt.signals_added} signals`;
          }}
          onImported={refresh}
        />
        <SourceUpload
          title="Import Florida licensure file"
          florida
          uploadFile={async (file) => {
            const { read, kept, skipped } = await client.importFloridaLicensure(file);
            return `${read} read · ${kept} kept · ${skipped} skipped`;
          }}
          onImported={refresh}
        />
      </div>
      {state.kind === "loading" && <p role="status">Loading source health…</p>}
      {state.kind === "error" && <p role="alert">{state.message}</p>}
      {state.kind === "ready" && (
        <>
          <div className="lead-management-grid">
            {state.data.sources.map((source) => {
              const details = sourceDetails.get(source.id);
              const status = source.last_status
                ? (sourceStatus.get(source.last_status) ?? "Run status unavailable")
                : "Awaiting first run";
              return (
                <section key={source.id} className="lead-management-card lead-management-form">
                  <h3>{details?.name ?? source.name}</h3>
                  <div className="lead-management-actions">
                    {details && <span className="lead-management-muted">{details.cadence}</span>}
                    <span
                      className="v2-tag"
                      data-status={source.last_status === "ok" && source.enabled ? "ok" : undefined}
                    >
                      {source.enabled ? status : "Upcoming"}
                    </span>
                  </div>
                  {source.last_ok_at && <p>Last successful run {leadTime(source.last_ok_at)} CT</p>}
                  {source.items_last_run !== null && source.last_status && (
                    <p>{source.items_last_run} records in latest run</p>
                  )}
                </section>
              );
            })}
          </div>
          <section className="lead-management-card">
            <h3>Email verification</h3>
            <p>{verifierLabel(state.data.verifier)}</p>
            {state.data.verifier?.last_checked_at && (
              <p>
                Last check{" "}
                <time dateTime={state.data.verifier.last_checked_at}>
                  {leadTime(state.data.verifier.last_checked_at)} CT
                </time>
              </p>
            )}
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
                    <strong>{sourceDetails.get(run.source_id)?.name ?? "Source run"}</strong>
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
