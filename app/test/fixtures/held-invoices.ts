export const deal = "00000000-0000-4000-8000-000000002054";
export const invoice = "00000000-0000-4000-8000-000000002055";
export const name = "Juniper Dental Lease";
export const day = "2020-04-01";
export const csrf = "example-dell-csrf";
export const cookie = "__Host-doctorcre_session=example-dell";
export const dealPath = `/api/engine/deals/${deal}`;
export const heldPath = `${dealPath}/held-invoices`;
export const applyPath = `${heldPath}/${invoice}/apply`;

export const selectedPayment = {
  payment_id: "00000000-0000-4000-8000-00000000205a",
  amount: "600.00",
  base_version: 6001,
};
const installments = [
  { payment_id: "00000000-0000-4000-8000-000000002056", amount: "400.00", base_version: 4001 },
  selectedPayment,
];
export const receipt = {
  invoice_id: invoice,
  deal_id: deal,
  payment_id: selectedPayment.payment_id,
  status: "applied",
  application_id: null,
};

const evidence = {
  invoice_id: invoice,
  evidence_ref: `local-mail:${invoice}`,
  sender: "invoices@example.test",
  deal_name: " JUNIPER  DENTAL LEASE ",
  client_name: null,
  property_address: null,
  occurred_at: "2020-04-02T04:30:00.000Z",
  email_date: day,
  status: "captured",
};

export function heldInvoiceRecording(count: 0 | 1 | 2, refuse: boolean) {
  const payments = installments.slice(installments.length - count);
  const requests: { method: string; path: string; csrf: string | null; origin: string | null; body?: unknown }[] = [];
  let closed = false;
  let refused = false;
  return {
    requests,
    async fetch(request: Request) {
      const { pathname: path } = new URL(request.url);
      const { method } = request;
      requests.push({
        method,
        path,
        csrf: request.headers.get("x-carr-csrf"),
        origin: request.headers.get("origin"),
        ...(method === "POST" && { body: await request.json() }),
      });
      if (path === "/auth/session" && method === "GET") {
        return Response.json(
          { actor: { slug: "dell", display: "Example Dell" }, csrf_token: csrf },
          { headers: { "x-doctorcre-partner-sign-in": "engine" } },
        );
      }

      const row = {
        id: deal,
        name,
        owner: "joe",
        type: "lease",
        phase: closed ? "closed" : "closing",
        operating_state: "active",
        source: "engine",
        base_version: 28,
        client_id: "00000000-0000-4000-8000-000000002052",
        client_name: "Juniper Dental",
        closed_on: closed ? "2020-05-01" : null,
        outcome: closed ? "won" : null,
        phase_change: null,
      };
      if (method === "GET" && path === "/api/engine/deals") {
        return Response.json({
          schema_version: "local-deals-board.v2",
          actor: "dell",
          deals: closed ? [] : [row],
          closed_deals: closed ? [row] : [],
          lost_deals: [],
        });
      }
      if (method === "GET" && path === dealPath) {
        return Response.json({
          ...row,
          deal_id: deal,
          email_follow_ups: [],
          invoice: {
            trigger: "lease_signed",
            triggered_on: null,
            payments: payments.map(({ payment_id: id }) => ({
              id,
              sent_on: closed && id === receipt.payment_id ? day : null,
              paid_on: null,
            })),
          },
        });
      }
      if (method === "GET" && path === heldPath) {
        return Response.json({
          invoices: closed ? [] : [evidence],
          payments: payments.map((payment) =>
            refused && payment.payment_id === selectedPayment.payment_id
              ? { ...payment, base_version: selectedPayment.base_version + 1 }
              : payment,
          ),
        });
      }
      if (method === "POST" && path === applyPath) {
        if (refuse && !refused) {
          refused = true;
          return Response.json(
            { error: "version_conflict", current_version: selectedPayment.base_version + 1 },
            { status: 409 },
          );
        }
        closed = true;
        return Response.json(receipt);
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  };
}
