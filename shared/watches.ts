export type DealWatch = {
	subject_type: "deal";
	subject_id: string;
	id: string;
	actor_id: string;
	state: "watching" | "paused" | "removed";
	policy: {
		change_kinds: (
			| "reply_arrived"
			| "lease_threshold_crossed"
			| "listing_status_changed"
		)[];
		include_self_changes: boolean;
		lease_threshold_days?: number[] | undefined;
		lease_threshold_months?: number[] | undefined;
	};
	lifecycle_version: number;
	baseline: {
		subject_type: "deal";
		subject_id: string;
		schema_version: "subject-watch-baseline.v1";
		version: number;
	};
	subscribed_at: string;
};

export type DealWatchRead = {
	watch: DealWatch | null;
	health: {
		status: "healthy" | "delayed" | "needs_repair";
		pending_count: number;
		last_success_at: string | null;
		oldest_pending_at: string | null;
	} | null;
};
