export type PartnerActivityKind =
	| "phase_move"
	| "step_done"
	| "deal_note"
	| "document_filed";

export type PartnerActivityItem = {
	id: string;
	kind: PartnerActivityKind;
	partner_name: string;
	deal_id: string;
	deal_name: string;
	summary: string;
	occurred_at: string;
};

export type PartnerActivityFeed = {
	total: number;
	items: PartnerActivityItem[];
};
