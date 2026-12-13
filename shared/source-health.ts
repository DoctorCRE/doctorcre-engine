/** @public */
export const SOURCE_KEYS = [
	"mail",
	"calendar",
	"doc",
	"calls",
	"nightly",
	"lead_radar",
	"territory_radar",
	"documents",
	"publisher",
] as const;

export type SourceReading = {
	status: "current" | "behind" | "unknown";
	last_success_at: string | null;
	oldest_unresolved_at: string | null;
};

export type SourceHealth = {
	checked_at: string;
	sources: Record<(typeof SOURCE_KEYS)[number], SourceReading>;
};
