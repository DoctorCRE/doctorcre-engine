import type { RelationshipParty } from "./relationships.ts";

export const WARM_PATH_STATUS = {
	directory_only: "Directory only",
	in_network: "In our network",
	proposed: "Proposed",
	introduced: "Introduced",
	selected: "Selected",
	worked: "Worked",
} as const;

export const WARM_DRAFT_LABEL = {
	permission: "Permission request",
	intro: "Warm introduction",
	cold: "Cold introduction",
	thank_you: "Thank-you",
	follow_up: "Follow-up",
} as const;

export type WarmDraft = { kind: keyof typeof WARM_DRAFT_LABEL; text: string };
type WarmPath = {
	id: string;
	via: RelationshipParty[];
	reason: string;
	drafts: WarmDraft[];
};
export type VendorWarmPaths = {
	status: keyof typeof WARM_PATH_STATUS;
	routes: WarmPath[];
	drafts: WarmDraft[];
	credits: { maker: string; outcomes: number }[];
};
