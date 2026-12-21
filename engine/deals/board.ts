import type { DealBoardRequest, Workspace } from "../../shared/deals.ts";

export { WORKSPACES, type Workspace } from "../../shared/deals.ts";

export type BoardInputs = DealBoardRequest & { partner: string };
export type Scope = { workspace: Workspace; account: string | null };
