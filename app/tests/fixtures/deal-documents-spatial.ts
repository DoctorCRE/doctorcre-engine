// Made-up deals for the Documents spatial specs: one file, a full filing with offer rounds, and extracted text.
import type { JsonValue } from "e2e";
import { populatedDealRoom } from "./spatial-records.ts";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const file = (index: number, name: string, version = 1): Json => ({
  id: uuid(12100 + index),
  name,
  kind: "loi",
  note: null,
  version,
  supersedes_id: null,
  bytes: 48_000 + index,
  content_type: "application/pdf",
  actor: index % 2 ? "dell" : "joe",
  prepared_at: `2026-11-${String(10 + (index % 18)).padStart(2, "0")}T15:00:00Z`,
});

export const sparseDocumentsId = uuid(12001);
export const sparseDocumentsRoom: Json = {
  ...populatedDealRoom,
  id: sparseDocumentsId,
  deal_id: sparseDocumentsId,
  name: "Example Sparse Documents Deal",
  documents: [file(0, "Example letter of intent.pdf")],
  attachments: [],
  offers: [],
};

const propertyA = uuid(12201);
const propertyB = uuid(12202);
const files = Array.from({ length: 18 }, (_, index) =>
  file(
    index + 1,
    `Example ${index % 3 ? "lease draft" : "letter of intent"} for the example medical office building suite ${200 + index} with a long file name.pdf`,
    1 + (index % 3),
  ),
);
const terms = (round: number) => ({
  rent_per_sf_yr: 28 - round * 0.75,
  nnn_per_sf_yr: round > 1 ? 7.1 : null,
  term_months: 60 + round * 12,
  ti_per_sf: round === 2 ? 0 : 35 + round * 5,
  free_rent_months: round,
  escalation_pct: 3,
  commencement_on: "2027-03-01",
  commencement_days_after_delivery: null,
  other_terms: `Example option to renew for two five-year terms; example exclusive for the practice's specialty in round ${round}.`,
  submarket_condition: round === 3 ? "tight" : "balanced",
});
const offer = (index: number, property: string, round: number, fromLandlord: boolean): Json => ({
  id: uuid(12300 + index),
  deal_id: rich,
  property_id: property,
  round,
  answers_round: round > 1 ? round - 1 : null,
  from_party_id: uuid(fromLandlord ? 12401 : 12402),
  from_party_name: fromLandlord ? "Example Landlord Group" : "Example Dental Group",
  from_role: fromLandlord ? "listing_agent" : "client",
  from_role_label: fromLandlord ? "Listing side" : "Client",
  offered_at: `2026-11-${String(2 + index * 3).padStart(2, "0")}T15:00:00Z`,
  expires_on: "2026-12-20",
  status: round === 3 ? "open" : "countered",
  ...terms(round),
  documents: [{ document_id: uuid(12101 + index), version: 1 }],
  claims: [
    {
      claim_type: "rent_floor",
      claim_type_label: "Rent floor",
      floor_rent_per_sf_yr: 25.5,
      quote: "Example: twenty-five fifty is the floor for this suite.",
      note: "Example note from the call.",
    },
  ],
});
const rich = uuid(12002);
export const richDocumentsId = rich;
export const richDocumentsRoom: Json = {
  ...populatedDealRoom,
  id: rich,
  deal_id: rich,
  name: "Example Rich Documents Deal",
  properties: [
    { id: propertyA, name: "Example Medical Plaza", address: "100 Example Way, Suite 200" },
    { id: propertyB, name: "Example Harbor Building", address: "200 Example Harbor Road" },
  ],
  documents: files,
  attachments: [],
  offers: [
    offer(0, propertyA, 1, true),
    offer(1, propertyA, 2, false),
    offer(2, propertyA, 3, true),
    offer(3, propertyB, 1, true),
  ],
};

const line = (page: number, index: number) =>
  `Example section ${page}.${index}: the example tenant may use the premises for a dental practice and related example uses.`;
/** Extracted text for any rich file: long enough on each page that the page pane scrolls inside. */
export const documentText = (document: string): JsonValue => ({
  document_id: document,
  content_hash: "b".repeat(64),
  extraction_id: uuid(12501),
  pages: [1, 2, 3].map((page) => Array.from({ length: 60 }, (_, index) => line(page, index + 1)).join("\n")),
});
/** One saved comment with its quote still available, so the viewer shows Open clause. */
export const documentComments = (deal: string, document: string): JsonValue => ({
  deal_id: deal,
  document_id: document,
  content_hash: "b".repeat(64),
  comments: [
    {
      id: uuid(12601),
      revision: 1,
      deal_id: deal,
      document_id: document,
      extraction_id: uuid(12501),
      comment: "Example comment: confirm the permitted use covers the example practice.",
      author_user_id: uuid(12602),
      author_slug: "joe",
      author_label: "Joe",
      can_edit: true,
      can_delete: true,
      created_at: "2026-11-20T15:00:00Z",
      updated_at: "2026-11-20T15:00:00Z",
      available: true,
      content_hash: "b".repeat(64),
      page: 1,
      start: 0,
      end: 40,
      quote: line(1, 1).slice(0, 40),
      open_text_href: `/deals?deal=${deal}&tab=documents`,
    },
  ],
  suggested_recipients: [],
});

/** A deal room the Engine did not send: Documents lists searchable files and opens their quoted lines. */
export const searchableDocumentsId = uuid(12003);
export const searchableDocumentsRoom: Json = Object.fromEntries(
  Object.entries({
    ...populatedDealRoom,
    id: searchableDocumentsId,
    deal_id: searchableDocumentsId,
    name: "Example Searchable Documents Deal",
    attachments: [],
    offers: [],
  }).filter(([key]) => key !== "email_follow_ups"),
);
export const searchableDocumentsPage: JsonValue = {
  ok: true,
  schema_version: "deal-documents.v1",
  documents: files.map((row, index) => ({
    id: row.id ?? null,
    display_name: row.name ?? null,
    document_type: index % 3 ? "Lease draft" : "Letter of intent",
    page_count: 1,
    content_hash: "c".repeat(64),
    stored_at: row.prepared_at ?? null,
  })),
  has_more: false,
  next_cursor: null,
};
/** Sixty quotable lines of one searchable file's retained text. */
export const searchableDocumentText = (deal: string, document: string): JsonValue => ({
  ok: true,
  schema_version: "deal-document-text.v1",
  text_format_version: "page-text.v1",
  deal_id: deal.toLowerCase(),
  attachment_id: document.toLowerCase(),
  content_hash: "c".repeat(64),
  text_hash: "d".repeat(64),
  status: "produced",
  page_count: 1,
  lines: Array.from({ length: 60 }, (_, index) => ({
    page: 1,
    line: index + 1,
    offset: 0,
    text: line(1, index + 1),
    end_of_line: true,
  })),
  next: null,
});
