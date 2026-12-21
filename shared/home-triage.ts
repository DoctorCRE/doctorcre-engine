import type { DocExclusionTarget } from "./doc-exclusion-rules.ts";

export type HomeCardDropRequest = {
	idempotency_key: string;
	card_id: string;
	item_id: string;
	base_version: string;
	draft: { id: string; version: number } | null;
	proposals: {
		id: string;
		activity_id: string | null;
		routing_revision: string;
	}[];
	reason?: string;
	remember?: DocExclusionTarget | null;
};

export type HomeCardDropReceipt = {
	ok: true;
	card_id: string;
	item_id: string;
	dropped: { draft_id: string | null; proposal_ids: string[] };
	exclusion_rule_id?: string;
	replayed?: true;
};

export type HomeFilingOptionsRequest = {
	proposal_id: string;
	activity_id: string;
	q?: string;
	kind?: "vendor" | "client" | "lead";
	after?: string;
};

export type HomeFilingOptions = {
	proposal_id: string;
	activity_id: string;
	routing_revision: string;
	filed_deals: { id: string; name: string }[];
	allowed: ("deal" | "vendor" | "client" | "lead")[];
	suggested: {
		kind: HomeFilingOptions["allowed"][number];
		id: string;
		name: string;
		why: string;
	}[];
	directory: {
		id: string;
		name: string;
		client: string | null;
		stage: string;
		parked: boolean;
		fileable: boolean;
	}[];
	matches: {
		kind: NonNullable<HomeFilingOptionsRequest["kind"]>;
		id: string;
		name: string;
		context: string | null;
	}[];
	next: string | null;
};
