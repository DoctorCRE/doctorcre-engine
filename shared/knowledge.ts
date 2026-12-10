import type {
	PlaybookGate,
	PlaybookResource,
	PlaybookRole,
} from "./deal-playbook.ts";

export type KnowledgeRevisionKey = { item_id: string; version: number };

export type KnowledgeSource = {
	id: string;
	locator: string | null;
	observed_on: string | null;
	document_id: string | null;
	activity_id: string | null;
	deal_id: string | null;
};

type KnowledgeValue = {
	amount?: string | number | null | undefined;
	upper_amount?: string | number | null | undefined;
	unit?: string | null | undefined;
	denominator?: string | number | null | undefined;
	denominator_unit?: string | null | undefined;
	ratio?: string | null | undefined;
	effective_on?: string | null | undefined;
	last_checked_on?: string | null | undefined;
};

export type KnowledgeRevision = KnowledgeRevisionKey &
	KnowledgeValue & {
		title: string;
		kind: string;
		status: string;
		current: boolean;
		changed_by: string | null;
		approved_by: string | null;
		changed_by_job: string | null;
		changed_at: string;
		approved_at: string | null;
		private: boolean;
		due_on: string | null;
		stale_reasons: string[];
		category_group?: string | null | undefined;
		subcategory?: string | null | undefined;
		notes?: string | null | undefined;
		measure?: string | null | undefined;
		age_band?: string | null | undefined;
		vendor_party_id?: string | null | undefined;
		loan_program?: string | null | undefined;
		expires_on?: string | null | undefined;
		topics: { topic: string }[];
		sources: KnowledgeSource[];
		scopes: (Record<string, string | null | undefined> & { id: string })[];
		playbook_gates?: Omit<PlaybookGate, "kind">[] | undefined;
		steps?:
			| {
					todo_key: string;
					phase: string;
					position: number;
					label: string;
					common: boolean;
					notes?: string | null | undefined;
					owner_role?: PlaybookRole | undefined;
					track?:
						| "main"
						| "alongside"
						| "after_close"
						| "conditional"
						| undefined;
					subtasks?: string[] | undefined;
					coaching?: string[] | undefined;
					resources?: PlaybookResource[] | undefined;
			  }[]
			| undefined;
	};

type KnowledgeTownReview = {
	property_id: string;
	market_id: string;
	city: string;
	source_locator: string;
	due_on: string;
	stale_reasons: string[];
};

export type KnowledgeList = {
	revisions: KnowledgeRevision[];
	town_confirmations?: KnowledgeTownReview[] | undefined;
};
export type KnowledgeRevisionDetail = {
	revision: KnowledgeRevision & { latest_version: number };
};

export type WorkflowTodo = { deal_id: string; todo_key: string };
export type PlaybookSnapshotRelease = { snapshot_id: string };
export type PlaybookSnapshotListItem = PlaybookSnapshotRelease & {
	released_at: string;
	released_by: string;
};
export type PlaybookSnapshotList = { snapshots: PlaybookSnapshotListItem[] };
export type PlaybookSnapshot = PlaybookSnapshotRelease & { content: string };
