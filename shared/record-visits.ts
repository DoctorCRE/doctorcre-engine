export type RecordKind = "deal" | "lead" | "client" | "vendor";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

export type VisitChangeSource = {
	kind:
		| "call"
		| "invoice_email"
		| "copied"
		| "next_step"
		| "critical_date"
		| "document"
		| "activity"
		| "email"
		| "lead_stage_move";
	id: string;
};

export type VisitChange<Value = JsonValue> = {
	change_id: string;
	numeric_change_id: string | null;
	source_kind: "change" | "imported";
	table_name: string;
	action: "insert" | "update" | "delete" | "erase" | "imported";
	field: string | null;
	fields: string[];
	summary: string;
	prior_known: boolean;
	prior_value: Value;
	new_known: boolean;
	new_value: Value;
	changed_at: string;
	who: string | null;
	job: string | null;
	source: VisitChangeSource | null;
	open_url: string | null;
};

export type RecordVisitSnapshot<Value = JsonValue> = {
	record_kind: RecordKind;
	record_id: string;
	baseline: boolean;
	last_seen_change_id: string;
	last_seen_at: string | null;
	baseline_established_at: string | null;
	snapshot_change_id: string;
	snapshot_receipt: string;
	unseen_count: number;
	has_more: boolean;
	changed_fields: string[];
	changes: VisitChange<Value>[];
};

export type AcknowledgeVisitResult = {
	ok: true;
	record_kind: RecordKind;
	record_id: string;
	baseline_established: boolean;
	last_seen_change_id: string;
	last_seen_at: string;
	baseline_established_at: string;
	acknowledged_count: number;
};
