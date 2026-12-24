import type { StepPurpose } from "./deals.ts";
import type { Partner } from "./directory.ts";
import type { RelationshipOutcomes } from "./relationship-outcomes.ts";

export const RELATIONSHIP_NETWORK_CONTRACT = "relationship-network.v1";
export const RELATIONSHIP_NETWORK_SCHEMA = "carr-relationship-network.v1";

export type RelationshipNode = {
	id: string;
	record_id: string;
	name: string;
	kind: "vendor" | "client" | "lead" | "deal" | "contact";
	territory: string | null;
	verticals: string[];
	owner: string | null;
	summary: string | null;
	contact_state: string;
	ref?: string | null;
	restricted?: boolean;
	contact_state_until?: string | null;
	city?: string | null;
	company_name?: string | null;
	outcome?: string | null;
	vendor_type?: string | null;
	also_client?: boolean;
};

export function isRelationshipClient(node: {
	kind: string;
	also_client?: boolean | undefined;
}) {
	return node.kind === "client" || node.also_client === true;
}

export type RelationshipEdge = {
	id: string;
	to: string;
	via: string | null;
	from: string;
	kind: string;
	when: string | null;
	detail: string | null;
	summary: string | null;
};
export type ReferralCount = {
	won: number;
	lost: number;
	deals: number;
	node_id: string;
};
type IntroductionSuggestion = Omit<RelationshipEdge, "kind" | "summary"> & {
	reason: string | null;
};

export type RelationshipNetwork = {
	schema: typeof RELATIONSHIP_NETWORK_SCHEMA;
	observed_at: string;
	valid_until: string;
	nodes: RelationshipNode[];
	edges: RelationshipEdge[];
	referrals: (ReferralCount & { win_rate: number | null })[];
	suggestions: IntroductionSuggestion[];
	relationship_outcomes?: RelationshipOutcomes;
	can_request_introductions?: boolean;
	focused_activity?: {
		id: string;
		party_id: string | null;
		kind: string;
		summary: string | null;
		occurred_at: string;
		author_name: string | null;
	} | null;
	focused_step?: {
		id: string;
		party_id: string | null;
		what: string;
		status: string | null;
		due_on: string | null;
		repeat_cadence: string | null;
		purpose: StepPurpose | null;
		change_id: number;
		set_at: string | null;
		set_by: string | null;
		set_from: string | null;
	} | null;
};

export type RelationshipParty = { party_id: string; name: string };
type Deal = { id: string; name: string; open: boolean };
type Introduction = {
	introduction_id: string;
	client: RelationshipParty;
	deal: Deal | null;
	introduced_on: string | null;
};
type IntroductionWithChoice = Introduction & { chosen: boolean };

export type VendorRelationships = {
	relationship_partner: Partner | null;
	sent_us: Introduction[];
	we_sent_them: (IntroductionWithChoice & { introduced_by: Partner | null })[];
	client_brought_in: IntroductionWithChoice[];
	worked_with: (Deal & { client: RelationshipParty | null })[];
	knows: RelationshipParty[];
	can_introduce: RelationshipParty[];
	counts: {
		sent_us: number;
		we_sent_them: number;
		chosen: number;
		knows: number;
	};
};
