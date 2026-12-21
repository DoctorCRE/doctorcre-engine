import type { DirectoryIdentity } from "../../../shared/directory.ts";
import type { RelationshipNetwork } from "../../../shared/relationships.ts";
import type { SearchRecordsResponse } from "../../../shared/search.ts";

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const text = (value: unknown): value is string => typeof value === "string";
const nonEmpty = (value: unknown): value is string => text(value) && value.length > 0;
const nullable = (value: unknown): value is string | null => value === null || text(value);

export function directoryName(row: unknown): DirectoryIdentity["name"] | null {
  return object(row) && nonEmpty(row.name) ? row.name : null;
}

type NetworkNode = Pick<RelationshipNetwork["nodes"][number], "id" | "name" | "kind" | "verticals">;

function networkNode(value: unknown): value is NetworkNode {
  return (
    object(value) &&
    nonEmpty(value.id) &&
    nonEmpty(value.name) &&
    value.name.trim().length > 0 &&
    (value.kind === "vendor" ||
      value.kind === "client" ||
      value.kind === "lead" ||
      value.kind === "deal" ||
      value.kind === "contact") &&
    Array.isArray(value.verticals) &&
    value.verticals.every(text) &&
    [value.territory, value.owner, value.summary, value.contact_state].every(
      (field) => field === undefined || nullable(field),
    )
  );
}

export function readNetworkNodeIds(value: unknown): Set<NetworkNode["id"]> | null {
  if (!object(value) || !Array.isArray(value.nodes)) return null;
  const ids = new Set<NetworkNode["id"]>();
  for (const node of value.nodes) {
    if (!networkNode(node) || ids.has(node.id)) return null;
    ids.add(node.id);
  }
  return ids;
}

type RecordMatches = Omit<SearchRecordsResponse, "files"> & { files?: SearchRecordsResponse["files"] };
type DealMatch = RecordMatches["deals"][number];
type PartyMatch = RecordMatches["parties"][number];
type DealLink = PartyMatch["deals"][number];
type CompanyLink = NonNullable<PartyMatch["companies"]>[number];
type FileMatch = SearchRecordsResponse["files"][number];
type EmailMatch = NonNullable<RecordMatches["emails"]>[number];

function dealLink(row: unknown): row is DealLink {
  return object(row) && nonEmpty(row.id) && nonEmpty(row.name) && (row.ref === undefined || nonEmpty(row.ref));
}

function companyLink(row: unknown): row is CompanyLink {
  return object(row) && nonEmpty(row.id) && nonEmpty(row.name);
}

function dealMatch(row: unknown): row is DealMatch {
  return dealLink(row) && "phase" in row && nullable(row.phase) && "owner" in row && nonEmpty(row.owner);
}

function partyMatch(row: unknown): row is PartyMatch {
  return (
    object(row) &&
    nonEmpty(row.id) &&
    nonEmpty(row.name) &&
    (row.kind === "person" || row.kind === "company") &&
    nullable(row.city) &&
    nullable(row.lead_id) &&
    Array.isArray(row.roles) &&
    row.roles.every((role) => role === "client" || role === "lead" || role === "vendor") &&
    Array.isArray(row.deals) &&
    row.deals.every(dealLink) &&
    (row.companies === undefined || (Array.isArray(row.companies) && row.companies.every(companyLink)))
  );
}

function fileMatch(row: unknown): row is FileMatch {
  return object(row) && nonEmpty(row.id) && nonEmpty(row.name) && nonEmpty(row.deal_id) && nonEmpty(row.deal_name);
}

function emailMatch(row: unknown): row is EmailMatch {
  return (
    object(row) &&
    nonEmpty(row.id) &&
    nonEmpty(row.subject) &&
    "received_at" in row &&
    nullable(row.received_at) &&
    nonEmpty(row.deal_id) &&
    nonEmpty(row.deal_name)
  );
}

export function readSearchRecords(payload: unknown): RecordMatches | null {
  if (
    !object(payload) ||
    payload.schema_version !== ("search.v1" satisfies RecordMatches["schema_version"]) ||
    !Array.isArray(payload.deals) ||
    !payload.deals.every(dealMatch) ||
    !Array.isArray(payload.parties) ||
    !payload.parties.every(partyMatch) ||
    (payload.files !== undefined && (!Array.isArray(payload.files) || !payload.files.every(fileMatch))) ||
    (payload.emails !== undefined && (!Array.isArray(payload.emails) || !payload.emails.every(emailMatch)))
  )
    return null;
  return {
    schema_version: payload.schema_version,
    deals: payload.deals,
    parties: payload.parties,
    ...(payload.files !== undefined ? { files: payload.files } : {}),
    ...(payload.emails !== undefined ? { emails: payload.emails } : {}),
  };
}
