export const SCALAR_DEAL_FIELDS = [
	"name",
	"kind",
	"reason",
	"owner_user_id",
	"market_id",
	"market_city",
	"closed_value",
	"parking_reason",
	"parking_note",
	"needs_attention",
	"renews_lease_id",
] as const;

export type ScalarDealField = (typeof SCALAR_DEAL_FIELDS)[number];
export type ScalarDealValue = string | number | boolean | null;

export type KnownScalarValue =
	| { known: true; value: ScalarDealValue }
	| { known: false; value: null };

export type HistoricalSourceSide = "before" | "after";

export type HistoricalFieldSource = {
	kind: "change" | "imported_change";
	id: string;
	side: HistoricalSourceSide;
};

export type ScalarFieldHistorySource =
	| { kind: "partner_edit" }
	| { kind: "job"; job: string }
	| {
			kind: "restore";
			receipt_id: string;
			source_kind: "change" | "imported_change" | "multi";
			source_ref: string;
	  }
	| {
			kind: "restore_undo";
			receipt_id: string;
			undoes_restore_id: string;
	  }
	| { kind: "imported"; cause: string };

export type ScalarFieldHistoryEntry = {
	source_kind: "change" | "imported_change";
	change_id: string;
	action: "insert" | "update" | "imported";
	changed_at: string;
	who: string | null;
	job: string | null;
	source: ScalarFieldHistorySource;
	before: KnownScalarValue;
	after: KnownScalarValue;
	restorable: boolean;
};

export type ScalarDealFieldHistory = {
	field: ScalarDealField;
	current_value: ScalarDealValue;
	current_version: number;
	history: ScalarFieldHistoryEntry[];
};

export type DealFieldRestoreEntry = {
	field: ScalarDealField;
	before: ScalarDealValue;
	after: ScalarDealValue;
	before_version: number;
	after_version: number;
	source?: HistoricalFieldSource;
};

export type DealFieldRestoreSummary = {
	receipt_id: string;
	deal_id: string;
	source_kind: "change" | "imported_change" | "multi";
	source_ref: string;
	change_id: number;
	actor: string | null;
	who: string | null;
	restored_at: string;
	undo_expires_at: string;
	undoable: boolean;
	undone_at: string | null;
	undo_receipt_id: string | null;
	fields: DealFieldRestoreEntry[];
};

export type DealScalarFieldHistory = {
	deal_id: string;
	fields: ScalarDealFieldHistory[];
	recent_restores: DealFieldRestoreSummary[];
};

export type DealFieldUndoReceipt = {
	receipt_id: string;
	deal_id: string;
	kind: "undo";
	source: "restore_undo";
	undoes_restore_id: string;
	change_id: number;
	actor: string;
	who: string | null;
	undone_at: string;
	already_undone?: true;
	fields: DealFieldRestoreEntry[];
};
