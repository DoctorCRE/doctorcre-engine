import type { DealBoardRequest, Workspace } from "../../shared/deals.ts";

export { WORKSPACES, type Workspace } from "../../shared/deals.ts";

export type BoardInputs = DealBoardRequest & {
	partner: string;
	defer_timeline?: boolean;
};
export type Scope = { workspace: Workspace; account: string | null };
