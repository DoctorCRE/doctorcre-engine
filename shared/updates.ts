export type UpdatesCount = { unread_count: number };
export type UpdatesPage<Row extends { source_id: string }> = UpdatesCount & {
	updates: Row[];
	next_before?: string | null;
};
export type UpdateChanges<Row extends { id: string }> = {
	changes: Row[];
	next_before: string | null;
};

export type Preferences = {
	time_zone: string;
	quiet_from: string | null;
	quiet_until: string | null;
	push_to_device: boolean;
	sweep_times: string[];
	sweep_holds_enabled: boolean;
	base_version: number;
};

export type SavePreferences = Omit<
	Preferences,
	"sweep_times" | "sweep_holds_enabled"
> & {
	idempotency_key: string;
	sweep_times?: string[] | undefined;
	sweep_holds_enabled?: boolean | undefined;
};

export type DateWarningPreferences = {
	offsets: Record<
		"option_notice" | "lease_end" | "loi_expiry" | "other",
		number[]
	>;
	delivery_time: string;
	push_enabled: boolean;
	push_to_device: boolean;
	effective_from: string | null;
	base_version: number;
};

export type MorningSummaryPreferences = Pick<
	Preferences,
	"push_to_device" | "quiet_from" | "quiet_until"
> & {
	time_zone: string;
	enabled: boolean;
	delivery_time: string;
	cutoff_time: string;
	effective_from: string | null;
	revision: number;
};
