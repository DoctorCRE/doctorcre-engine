type Times = {
	starts_at: string;
	ends_at: string;
	observed_at: string;
};

export type StoredOccurrence = Times & {
	revision: number;
	status: "scheduled" | "moved" | "cancelled";
};

type ObservedOccurrence = Times & {
	status: "scheduled" | "cancelled";
};

type OccurrenceChange = {
	action: "insert" | "unchanged" | "moved" | "cancelled" | "restored" | "stale";
	row: StoredOccurrence;
};

export function occurrenceChange({
	stored,
	observed,
}: {
	stored: StoredOccurrence | null;
	observed: ObservedOccurrence;
}): OccurrenceChange {
	if (!stored) return { action: "insert", row: { ...observed, revision: 1 } };
	const { observed_at } = observed;
	if (Date.parse(observed_at) < Date.parse(stored.observed_at))
		return { action: "stale", row: stored };

	const revision = stored.revision + 1;
	if (observed.status === "cancelled") {
		if (stored.status === "cancelled")
			return { action: "unchanged", row: { ...stored, observed_at } };
		return {
			action: "cancelled",
			row: { ...stored, status: "cancelled", revision, observed_at },
		};
	}

	const moved =
		Date.parse(stored.starts_at) !== Date.parse(observed.starts_at) ||
		Date.parse(stored.ends_at) !== Date.parse(observed.ends_at);
	if (stored.status === "cancelled")
		return {
			action: "restored",
			row: { ...observed, status: moved ? "moved" : "scheduled", revision },
		};
	if (moved)
		return { action: "moved", row: { ...observed, status: "moved", revision } };
	return { action: "unchanged", row: { ...stored, observed_at } };
}
