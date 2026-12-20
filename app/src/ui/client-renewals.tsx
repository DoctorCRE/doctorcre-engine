import { useEffect, useReducer } from "react";
import { z } from "zod";
import { createBoundedRoot } from "./error-boundary.tsx";

const leaseDecision = z.object({
  lease_id: z.guid(),
  lease_version_id: z.guid(),
  tenant_party_id: z.guid(),
  tenant_name: z.string(),
  address: z.string(),
  days_left: z.int().nonnegative(),
  expiration_on: z.iso.date(),
  notice_on: z.iso.date().nullable(),
  renewed_by: z.object({ deal_id: z.guid(), name: z.string() }).nullable(),
});
type Decision = z.infer<typeof leaseDecision>;
const path = "/api/engine/lease-decisions";
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const format = (day: string) => date.format(new Date(day));
const decision = (row: Decision) =>
  row.notice_on ? `Notice due ${format(row.notice_on)}` : `Expires ${format(row.expiration_on)}`;

async function read(request: typeof fetch, signal: AbortSignal, id?: string) {
  const response = await request(id ? `${path}?lease_id=${z.guid().parse(id)}` : path, { cache: "no-store", signal });
  if (!response.ok) throw Error("Renewals unavailable");
  return leaseDecision.array().parse(await response.json());
}

// Re-read the selected lease on Deals. Only IDs travel in the link.
export async function renewalClient(request: typeof fetch, params: URLSearchParams, signal: AbortSignal) {
  const lease = params.get("renew");
  if (!lease) return;
  const [row] = await read(request, signal, lease);
  if (!row || row.lease_id !== lease || row.lease_version_id !== params.get("leaseVersion") || row.renewed_by) return;
  return {
    id: row.tenant_party_id,
    name: row.tenant_name,
    renewal: { lease, version: row.lease_version_id, address: row.address, decision: decision(row) },
  };
}

function reviewLink(row: Decision) {
  const params = new URLSearchParams({ renew: row.lease_id, leaseVersion: row.lease_version_id });
  return `/deals?${params}`;
}

type Read = Decision[] | "failed" | "loading";
function transition(current: Read, event: Read): Read {
  if (event === "loading" || current === "loading") return event;
  return current;
}

function Renewals({ request }: { request: typeof fetch }) {
  const [rows, dispatch] = useReducer(transition, "loading");
  const loading = rows === "loading";
  useEffect(() => {
    const refresh = (event: PageTransitionEvent) => {
      if (event.persisted) dispatch("loading");
    };
    // eslint-disable-next-line no-restricted-syntax -- One read per restored page, cancelled on unmount.
    window.addEventListener("pageshow", refresh);
    return () => window.removeEventListener("pageshow", refresh);
  }, []);
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    void read(request, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) dispatch(data);
      },
      () => {
        if (!controller.signal.aborted) dispatch("failed");
      },
    );
    return () => controller.abort();
  }, [request, loading]);
  return (
    <section className="anniversaries" aria-label="Renewals" aria-busy={loading}>
      {rows === "loading" ? (
        <p className="anniversary-note" role="status">
          Checking leases…
        </p>
      ) : rows === "failed" ? (
        <div className="anniversary-state" role="alert">
          <p>Couldn’t load renewals.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={() => dispatch("loading")}>
            Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <p className="anniversary-empty">No renewal notices or expirations in the next 24 months.</p>
      ) : (
        <>
          <p className="anniversary-note">
            Next renewal notice or expiration within 24 months. Review dates on the deal. No notices are sent.
          </p>
          <div className="anniversary-scroll">
            <table className="anniversary-table">
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Renewal</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Days left</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.lease_id}>
                    <td>
                      <a href={`/clients?record=${row.tenant_party_id}`}>
                        {row.tenant_name.trim() || "Unnamed client"}
                      </a>
                    </td>
                    <td>
                      {row.renewed_by ? (
                        <a href={`/deals?deal=${row.renewed_by.deal_id}`}>
                          {row.renewed_by.name} · {row.address}
                        </a>
                      ) : (
                        <a href={reviewLink(row)}>Review renewal · {row.address}</a>
                      )}
                    </td>
                    <td>
                      <time dateTime={row.notice_on ?? row.expiration_on}>{decision(row)}</time>
                    </td>
                    <td>{row.days_left === 0 ? "Today" : `${row.days_left} d`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export function mountClientRenewals(host: HTMLElement, request: typeof fetch) {
  const root = createBoundedRoot(host, "client-renewals");
  root.render(<Renewals request={request} />);
  return () => root.unmount();
}
