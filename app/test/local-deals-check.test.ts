import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type Deal = { id: string; name: string; [detail: string]: unknown };
type LocalDealsModelModule = {
  dealsNeedingAttention: (deals: Deal[]) => Deal[];
  urgencyOrder: (deals: Deal[], today: string) => Deal[];
  automaticMove: (deal: Deal) => unknown;
  dealNoteArgs: (args: { text: string }, version: string, pending: { request: object } | null, now: string) => object;
  noteEntries: (deal: { activities: object[]; thread: object[] }) => { summary: string; original: string }[];
  PHASE_TRIGGERS: Record<string, string>;
};
function isLocalDealsModelModule(value: unknown): value is LocalDealsModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "dealsNeedingAttention" in value &&
    typeof value.dealsNeedingAttention === "function" &&
    "urgencyOrder" in value &&
    typeof value.urgencyOrder === "function" &&
    "automaticMove" in value &&
    typeof value.automaticMove === "function" &&
    "dealNoteArgs" in value &&
    typeof value.dealNoteArgs === "function" &&
    "noteEntries" in value &&
    typeof value.noteEntries === "function" &&
    "PHASE_TRIGGERS" in value &&
    typeof value.PHASE_TRIGGERS === "object" &&
    value.PHASE_TRIGGERS !== null &&
    Object.values(value.PHASE_TRIGGERS).every((value: unknown) => typeof value === "string")
  );
}
const localDealsModelModule: unknown = await import(import.meta.resolve("../src/ui/js/local-deals-model.ts"));
if (!isLocalDealsModelModule(localDealsModelModule))
  throw new Error("Missing expected exports from ../js/local-deals-model.js");
const { dealsNeedingAttention, urgencyOrder, automaticMove, dealNoteArgs, noteEntries, PHASE_TRIGGERS } =
  localDealsModelModule;

type DealItemsModule = {
  autoHtml: (deal: Deal) => string;
  automaticPhaseReceipt: (deal: Deal, prior: null, options: { showEngineMoves: boolean }) => unknown;
  renderEndedDealList: (
    document: Document,
    options: { rows: Deal[]; dealTypeLabel: () => string; canUndo?: boolean; lost?: boolean },
  ) => void;
  renderPhaseReceipt: (deal: Deal, receipt: unknown, detail: string) => string;
  renderInvoiceClose: (deal: Deal, canUndo: boolean) => string;
};
function isDealItemsModule(value: unknown): value is DealItemsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "autoHtml" in value &&
    typeof value.autoHtml === "function" &&
    "automaticPhaseReceipt" in value &&
    typeof value.automaticPhaseReceipt === "function" &&
    "renderEndedDealList" in value &&
    typeof value.renderEndedDealList === "function" &&
    "renderPhaseReceipt" in value &&
    typeof value.renderPhaseReceipt === "function" &&
    "renderInvoiceClose" in value &&
    typeof value.renderInvoiceClose === "function"
  );
}
const dealItemsModule: unknown = await import(import.meta.resolve("../src/ui/js/deal-items.ts"));
if (!isDealItemsModule(dealItemsModule)) throw new Error("Missing expected exports from ../src/ui/js/deal-items.ts");
const { autoHtml, automaticPhaseReceipt, renderEndedDealList, renderPhaseReceipt, renderInvoiceClose } =
  dealItemsModule;

type DealReviewModelModule = {
  localDeals: <T extends { id: string }>(deals: T[], owner?: string) => T[];
};
function isDealReviewModelModule(value: unknown): value is DealReviewModelModule {
  return typeof value === "object" && value !== null && "localDeals" in value && typeof value.localDeals === "function";
}
const dealReviewModelModule: unknown = await import(import.meta.resolve("../src/ui/js/deal-review-model.ts"));
if (!isDealReviewModelModule(dealReviewModelModule))
  throw new Error("Missing expected exports from ../js/deal-review-model.js");
const { localDeals } = dealReviewModelModule;

const base = {
  id: "demo-1",
  name: "Demo One",
  phase: "Research",
  owner: "joe",
  next_step: "Confirm tour",
  last_touch: "2026-10-01",
  last_review_at: "2026-10-01T16:00:00Z",
};
test("local scope excludes national and invoiced assignments and filters only owner", () => {
  const rows = [
    base,
    { ...base, id: "national", workspace_kind: "national_account" },
    { ...base, id: "parent", account_client_id: "demo-account" },
    { ...base, id: "invoice", invoiced_on: "2026-10-01" },
    { ...base, id: "dell", owner: "dell" },
  ];
  assert.deepEqual(
    localDeals(rows).map((d) => d.id),
    ["demo-1", "dell"],
  );
  assert.deepEqual(
    localDeals(rows, "joe").map((d) => d.id),
    ["demo-1"],
  );
});
test("the attention list keeps active deals with a recorded reason", () => {
  const flagged = { ...base, attention: { reason: "Confirm the next step" } };
  assert.deepEqual(
    dealsNeedingAttention([
      base,
      flagged,
      { ...flagged, operating_state: "parked" },
      { ...base, attention: { reason: " " } },
      { ...base, needs_attention: true },
    ]),
    [flagged],
  );
});
test("an overdue next step sorts first", () => {
  const overdue = { ...base, id: "overdue", next_date: "2026-09-30" };
  assert.equal(required(urgencyOrder([base, overdue], "2026-10-01")[0]).id, "overdue");
});
test("a new note uses the supplied timestamp and a retry keeps the original", () => {
  const args = { text: "Synthetic note" };
  const first = dealNoteArgs(args, "demo-change", null, "2026-10-01T17:00:00.000Z");
  assert.deepEqual(first, { ...args, seen_change_id: "demo-change", happened_at: "2026-10-01T17:00:00.000Z" });
  assert.deepEqual(dealNoteArgs(args, "demo-change", { request: first }, "2026-10-01T17:01:00.000Z"), first);
});
test("automatic move and invoice close name only dated evidence with an exact undo target", () => {
  const change = {
    event_id: "event-1",
    prior_phase: "research",
    phase: "negotiation",
    automatic: true,
    reason: "LOI sent",
    evidence_date: "2026-10-03",
  };
  assert.match(
    autoHtml({ ...base, phase_change: change }),
    /Moved automatically: LOI sent<\/span> <time[^>]*>Sat, Oct 3, 2026<\/time>/,
  );
  assert.match(
    autoHtml({ ...base, phase: "Closed", phase_change: { ...change, phase: "closed", reason: "invoice" } }),
    /Closed automatically: invoice<\/span> <time[^>]*>Sat, Oct 3, 2026<\/time>/,
  );
  for (const field of ["event_id", "prior_phase", "evidence_date"])
    assert.equal(automaticMove({ ...base, phase_change: { ...change, [field]: null } }), null);
  assert.equal(automaticMove({ ...base, phase_change: { ...change, automatic: false } }), null);
  assert.match(
    autoHtml({ ...base, phase_change: { ...change, reason: null } }),
    /Moved automatically: phase changed<\/span> <time[^>]*>Sat, Oct 3, 2026<\/time>/,
  );
});
test("notes summarize but retain original entry, including hostile text as data", () => {
  const original = `Demo email <script>never execute</script> ${"Detailed clause. ".repeat(40)}`;
  const entries = noteEntries({
    activities: [{ id: "a", kind: "email", summary: "LOI submitted", detail: original, occurred_at: "2026-10-01" }],
    thread: [],
  });
  assert.equal(required(entries[0]).summary, "LOI submitted");
  assert.equal(required(entries[0]).original, original);
  assert.equal(PHASE_TRIGGERS.closing, "Due-diligence deadline passed");
});

test("open local deals omit closed phases, terminal outcomes and invoices, including parked closures", () => {
  const rows = [
    base,
    { ...base, id: "closed", phase: "Closed" },
    { ...base, id: "closed-slug", phase: "closed", operating_state: "parked" },
    { ...base, id: "won", outcome: "won" },
    { ...base, id: "paused", outcome: "paused" },
    { ...base, id: "invoiced", invoiced_on: "2026-10-01" },
  ];
  assert.deepEqual(
    localDeals(rows).map((d) => d.id),
    ["demo-1"],
  );
});

test("only active prospective clients remain on the deal board in every phase", () => {
  const prospect = { ...base, client_status: "prospect", prospect_engagement_status: "active" };
  const rows = [
    prospect,
    { ...prospect, id: "inactive", prospect_engagement_status: "inactive" },
    { ...prospect, id: "inactive-research", phase: "Research", prospect_engagement_status: "inactive" },
    { ...prospect, id: "unknown", prospect_engagement_status: null },
    { ...base, id: "client", client_status: "active", prospect_engagement_status: "inactive" },
  ];
  assert.deepEqual(
    localDeals(rows).map((d) => d.id),
    ["demo-1", "client"],
  );
});

test("active backfilled and newly created prospects retain board membership, including parked deals", () => {
  const rows = ["On Deck", "Research", "Negotiation", "Legal", "Closing"].flatMap((phase, index) => [
    { ...base, id: `existing-${index}`, phase, client_status: "prospect", prospect_engagement_status: "active" },
    {
      ...base,
      id: `parked-${index}`,
      phase,
      client_status: "prospect",
      prospect_engagement_status: "active",
      operating_state: "parked",
    },
  ]);
  rows.push({
    ...base,
    id: "new-prospect",
    phase: "On Deck",
    client_status: "prospect",
    prospect_engagement_status: "active",
  });
  assert.deepEqual(
    localDeals(rows).map((d) => d.id),
    rows.map((d) => d.id),
  );
  const explicitlyInactive = rows.map((d) =>
    d.id === "existing-0" ? { ...d, prospect_engagement_status: "inactive" } : d,
  );
  assert.deepEqual(
    localDeals(explicitlyInactive).map((d) => d.id),
    rows.slice(1).map((d) => d.id),
  );
});

test("orders overdue deals by their oldest open item", () => {
  const deal = (id: string, due: string, next: string) => ({
    id,
    name: id,
    phase: "Research",
    next_step: "Follow up",
    next_date: next,
    items: [{ status: "open", due_on: due }],
  });
  assert.deepEqual(
    urgencyOrder(
      [deal("recent", "2026-10-09", "2026-01-01"), deal("old", "2026-10-01", "2026-10-09")],
      "2026-10-10",
    ).map((d) => d.id),
    ["old", "recent"],
  );
});

test("automatic receipts show their source to partners", () => {
  const event = { event_id: "event-1", automatic: true, evidence_date: "2026-10-03" };
  const receipts: [string | undefined, string, string][] = [
    ["invoice", "closed", "Closed automatically: Invoice received"],
    ["call_capture", "closed", "Closed automatically"],
    ["copied", "closed", "Closed automatically"],
    ["copied", "research", "Moved automatically"],
    ["call_capture", "research", "Moved automatically"],
    [undefined, "closed", "Moved automatically"],
  ];
  for (const [source, phase, label] of receipts) {
    const deal = { ...base, phase_change: { ...event, source, phase } };
    assert.match(
      renderPhaseReceipt(deal, automaticPhaseReceipt(deal, null, { showEngineMoves: true }), ""),
      new RegExp(label),
    );
  }
});

test("automatic receipts keep their captions and offer Undo only when allowed", () => {
  const deal = {
    id: "demo",
    name: "Example",
    seen: 4,
    phase_change: {
      source: "copied",
      automatic: true,
      event_id: "event",
      prior_phase: "legal",
      phase: "closed",
      evidence_date: "2026-11-17",
      undoable: false,
    },
  };
  const html = renderPhaseReceipt(deal, automaticPhaseReceipt(deal, null, { showEngineMoves: true }), "");
  assert.match(html, /Closed automatically/);
  assert.doesNotMatch(html, /data-undo-phase/);
  const view = new JSDOM('<input id="closedSearch"><div id="closedCount"></div><div id="closedDealsList"></div>').window
    .document;
  const render = (row: Deal) => {
    renderEndedDealList(view, { rows: [row], dealTypeLabel: () => "", canUndo: true });
    return required(view.querySelector("#closedDealsList")).innerHTML;
  };
  assert.doesNotMatch(render(deal), /data-undo-phase/);
  assert.match(render({ ...deal, phase_change: { ...deal.phase_change, undoable: true } }), /data-undo-phase/);
  const invoice = { ...deal, phase_change: { ...deal.phase_change, source: "invoice", undoable: true } };
  assert.match(render(invoice), /data-undo-invoice/);
  assert.doesNotMatch(
    renderInvoiceClose({ ...invoice, phase_change: { ...invoice.phase_change, undoable: false } }, true),
    /data-undo-invoice/,
  );
});

test("Lost deals says when its loss reason was not recorded", () => {
  const view = new JSDOM('<input id="closedSearch"><div id="closedCount"></div><div id="closedDealsList"></div>').window
    .document;
  const rows = [{ id: "sample-lost", name: "Sample Lost Deal", outcome: "lost", lost_reason: null }];
  renderEndedDealList(view, { rows, dealTypeLabel: () => "", lost: true });
  assert.equal(view.querySelector("#closedDealsList dt:nth-of-type(1)")?.textContent, "Client");
  const reason = [...view.querySelectorAll("#closedDealsList dt")].find(
    (term) => term.textContent === "Reason for loss",
  );
  assert.equal(reason?.nextElementSibling?.textContent, "Not recorded before this system");
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
