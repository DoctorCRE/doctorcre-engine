import type { ProspectClient } from "./js/live-client.ts";
import type { NameMatchFacts } from "./name-match.ts";

type PartyKind = "person" | "company";
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Match = NameMatchFacts & { id: string; display_name: string; kind: PartyKind; how_found?: string | null };
const isId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
function isMatch(value: unknown): value is Match {
  return (
    object(value) &&
    isId(value.id) &&
    typeof value.display_name === "string" &&
    (value.how_found === undefined || value.how_found === null || typeof value.how_found === "string") &&
    (value.city === undefined || value.city === null || typeof value.city === "string") &&
    (value.deal_count === undefined || typeof value.deal_count === "number") &&
    (value.is_national_account === undefined || typeof value.is_national_account === "boolean") &&
    (value.kind === "person" || value.kind === "company")
  );
}

type PartyRequest = ProspectClient["prospectRequest"];

export async function searchParties(
  request: PartyRequest,
  query: string,
  signal: AbortSignal,
  scope: "prospects" | "clients" | "all" = "prospects",
) {
  const params = new URLSearchParams({ query });
  if (scope === "clients") params.set("role", "client");
  const path = scope === "prospects" ? "/api/engine/prospects/search" : "/api/engine/parties/search";
  const response = await request(`${path}?${params}`, { signal });
  if (!response.ok) throw new Error("Party search unavailable");
  const data: unknown = await response.json();
  return object(data) && Array.isArray(data.parties) ? data.parties.filter(isMatch) : [];
}
