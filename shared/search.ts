export const SEARCH_RECORDS_VERSION = "search.v1";

type DealLink = { id: string; name: string; ref?: string };
type CompanyLink = { id: string; name: string };
export type SearchEmail = {
	id: string;
	subject: string;
	received_at: string | null;
	deal_id: string;
	deal_name: string;
};
export type SearchRecords = {
	parties: {
		id: string;
		kind: "person" | "company";
		name: string;
		city: string | null;
		lead_id: string | null;
		roles: ("client" | "lead" | "vendor")[];
		deals: DealLink[];
		/** A person's current companies; absent from connector reads. */
		companies?: CompanyLink[];
	}[];
	deals: (DealLink & { phase: string | null; owner: string })[];
	files: { id: string; name: string; deal_id: string; deal_name: string }[];
	emails?: SearchEmail[];
};
export type SearchRecordsResponse = SearchRecords & {
	schema_version: typeof SEARCH_RECORDS_VERSION;
};

type LegacyFindDeal = {
	name: string | null;
	phase: string | null;
	owner: string | null;
	client_ref: string | null;
	invoiced_on: string | null;
	closed_on: string | null;
	lane: string | null;
	outcome: string | null;
};
export type LegacyFind = {
	parties: {
		ref: string;
		kind: string | null;
		name: string | null;
		city: string | null;
		specialty: string | null;
		org_name: string | null;
		merged: boolean | null;
	}[];
	deals: LegacyFindDeal[];
	connections: {
		from_ref: string | null;
		from_name: string | null;
		kind: string | null;
		to_ref: string | null;
		to_name: string | null;
		note: string | null;
	}[];
	organizations: {
		name: string | null;
		refs: string[];
		live_rows: number;
		role_refs: string[];
		live_as_role: number;
		retired_aliases: number;
		retired_refs: (string | null)[];
		retired_refs_truncated: boolean;
		all_retired: boolean;
	}[];
	lead_client_links: {
		lead_ref: string | null;
		lead_name: string | null;
		client_ref: string | null;
		client_name: string | null;
		link_basis: string | null;
		either_merged: boolean | null;
	}[];
	deals_via_link: LegacyFindDeal[];
	note: string;
};
