import type { Page } from "playwright";
import type { lead, workspace } from "./leads-workspace-fixture.mjs";

export function routeLeads(
  page: Page,
  options?: {
    getBoard?: typeof workspace;
    getGroupedBoard?: (group: string) => ReturnType<typeof workspace>;
    leadCounts?: { schema_version: "lead-counts.v1"; hot_leads: number; engaged: number; etl_sent: number };
    actor?: string;
    engineSignIn?: boolean;
    getQuiet?: () => unknown;
    getReasons?: (args: unknown) => unknown;
    getDetail?: (row: ReturnType<typeof lead> | undefined, args: { correspondence_cursor?: unknown }) => unknown;
    saveLead?: (leadId: string, args: Record<string, unknown>) => Response | Promise<Response>;
  },
): Promise<void>;

export function chooseFilter(
  page: Page,
  filter: "owner" | "market" | "specialty" | "stage" | "reachability",
  value: string,
): Promise<void>;
