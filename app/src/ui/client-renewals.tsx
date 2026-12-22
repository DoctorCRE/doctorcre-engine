import { useCallback, useEffect, useReducer } from "react";
import { z } from "zod";
import {
  LEASE_DATE_PROPOSALS_VERSION,
  type LeaseDateProposal,
  type LeaseDateProposalsRead,
  leaseExtractionStatuses,
} from "../../../shared/lease-review.ts";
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

const leaseDateProposals = z.object({
  schema_version: z.literal(LEASE_DATE_PROPOSALS_VERSION),
  items: z
    .object({
      deal_id: z.guid(),
      deal_name: z.string(),
      client_party_id: z.guid(),
      client_name: z.string(),
      document_id: z.guid(),
      document_name: z.string(),
      document_kind: z.string(),
      extraction_status: z.enum(leaseExtractionStatuses),
      read_dates: z.object({
        executed_on: z.iso.date().nullable(),
        commencement_on: z.iso.date().nullable(),
        expiration_on: z.iso.date().nullable(),
      }),
      review_href: z.templateLiteral(["/deals?deal=", z.guid()]),
    })
    .array(),
}) satisfies z.ZodType<LeaseDateProposalsRead>;

async function readProposals(request: typeof fetch, signal: AbortSignal) {
  const response = await request("/api/engine/lease-date-proposals", { cache: "no-store", signal });
  if (!response.ok) throw Error("Lease dates unavailable");
  return leaseDateProposals.parse(await response.json()).items;
}

const unreadDates: Record<LeaseDateProposal["extraction_status"], string> = {
  produced: "Dates not found — confirm on deal",
  no_text: "Scanned PDF — confirm on deal",
  unavailable: "Not read yet",
  pending: "Not read yet",
};

function readDates({ read_dates: { commencement_on, expiration_on }, extraction_status }: LeaseDateProposal) {
  if (commencement_on && expiration_on) return `${format(commencement_on)} – ${format(expiration_on)}`;
  if (commencement_on) return `Starts ${format(commencement_on)}`;
  if (expiration_on) return `Ends ${format(expiration_on)}`;
  return unreadDates[extraction_status];
}

// Each read settles on its own, so the 24-month list never waits on closed-deal lease dates.
type Read<T> = T | "failed" | "loading";

function ClosedDealLeaseDates({ proposals }: { proposals: Read<LeaseDateProposal[]> }) {
  if (proposals === "loading") return null;
  if (proposals === "failed") return <p className="anniversary-note">Couldn’t load lease dates from closed deals.</p>;
  if (proposals.length === 0) return null;
  return (
    <section className="lease-dates" aria-labelledby="leaseDatesHeading">
      <h2 id="leaseDatesHeading" className="lease-dates-heading">
        Lease dates from closed deals
      </h2>
      <p className="anniversary-note">Filed leases whose dates aren’t confirmed yet. Confirm them on the deal.</p>
      <div className="anniversary-scroll">
        <table className="anniversary-table lease-dates-table">
          <thead>
            <tr>
              <th scope="col">Client</th>
              <th scope="col">Deal · File</th>
              <th scope="col">Read dates</th>
              <th scope="col">Review</th>
            </tr>
          </thead>
          <tbody>
            {proposals.map((row) => (
              <tr key={row.deal_id}>
                <td>
                  <a href={`/clients?record=${row.client_party_id}`}>{row.client_name.trim() || "Unnamed client"}</a>
                </td>
                <td>
                  <span className="lease-dates-deal">{row.deal_name}</span>
                  <span className="lease-dates-file">{row.document_name}</span>
                </td>
                <td>{readDates(row)}</td>
                <td>
                  <a href={row.review_href}>Review &amp; confirm</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function reviewLink(row: Decision) {
  const params = new URLSearchParams({ renew: row.lease_id, leaseVersion: row.lease_version_id });
  return `/deals?${params}`;
}

function useRead<T>(load: (request: typeof fetch, signal: AbortSignal) => Promise<T>, request: typeof fetch) {
  const [state, dispatch] = useReducer(
    (current: Read<T>, event: Read<T>) => (event === "loading" || current === "loading" ? event : current),
    "loading",
  );
  const loading = state === "loading";
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const settle = (event: Read<T>) => {
      if (!controller.signal.aborted) dispatch(event);
    };
    load(request, controller.signal).then(settle, () => settle("failed"));
    return () => controller.abort();
  }, [load, request, loading]);
  return [state, dispatch] as const;
}

function Renewals({ request }: { request: typeof fetch }) {
  const [decisions, dispatchDecisions] = useRead(read, request);
  const [proposals, dispatchProposals] = useRead(readProposals, request);
  const reload = useCallback(() => {
    dispatchDecisions("loading");
    dispatchProposals("loading");
  }, [dispatchDecisions, dispatchProposals]);
  useEffect(() => {
    const refresh = (event: PageTransitionEvent) => {
      if (event.persisted) reload();
    };
    // eslint-disable-next-line no-restricted-syntax -- One read per restored page, cancelled on unmount.
    window.addEventListener("pageshow", refresh);
    return () => window.removeEventListener("pageshow", refresh);
  }, [reload]);
  return (
    <section className="anniversaries" aria-label="Renewals" aria-busy={decisions === "loading"}>
      {decisions === "loading" ? (
        <p className="anniversary-note" role="status">
          Checking leases…
        </p>
      ) : decisions === "failed" ? (
        <div className="anniversary-state" role="alert">
          <p>Couldn’t load renewals.</p>
          <button type="button" className="v2-btn v2-btn--secondary" onClick={reload}>
            Retry
          </button>
        </div>
      ) : (
        <Decisions rows={decisions} />
      )}
      <ClosedDealLeaseDates proposals={proposals} />
    </section>
  );
}

function Decisions({ rows }: { rows: Decision[] }) {
  return rows.length === 0 ? (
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
                  <a href={`/clients?record=${row.tenant_party_id}`}>{row.tenant_name.trim() || "Unnamed client"}</a>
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
  );
}

export function mountClientRenewals(host: HTMLElement, request: typeof fetch) {
  const root = createBoundedRoot(host, "client-renewals");
  root.render(<Renewals request={request} />);
  return () => root.unmount();
}
