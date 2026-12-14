// Spend is read from Meta every 15 minutes, so an hour without a reading means four missed reads.
const spendFreshForMs = 60 * 60_000;

/** What the Engine knows about an ad's spend; only `measured` and `not_running` figures are complete. */
export type SpendMeasure =
	| { state: "not_running" }
	| { state: "measured"; read_at: string }
	| { state: "first_read_due"; activated_at: string }
	| { state: "unavailable"; since: string };

export function spendMeasure({
	activated_at,
	final_at,
	read_at,
	today_read_at,
	now,
}: {
	activated_at: string | null;
	final_at: string | null;
	/** The latest reading of any day. */
	read_at: string | null;
	/** The latest reading of the current Central day. */
	today_read_at: string | null;
	now: Date;
}): SpendMeasure {
	if (activated_at === null) return { state: "not_running" };
	// A reading taken after the ad stopped delivering is its final spend.
	if (final_at !== null)
		return read_at !== null && Date.parse(read_at) >= Date.parse(final_at)
			? { state: "measured", read_at }
			: { state: "unavailable", since: read_at ?? activated_at };
	const stale = now.getTime() - spendFreshForMs;
	// Meta leaves out a day it has not reported, so a fresh reading of other days says nothing about today.
	if (today_read_at !== null && Date.parse(today_read_at) > stale)
		return { state: "measured", read_at: today_read_at };
	if (read_at === null && Date.parse(activated_at) > stale)
		return { state: "first_read_due", activated_at };
	return {
		state: "unavailable",
		since: today_read_at ?? read_at ?? activated_at,
	};
}

export const spendKnown = (measure: SpendMeasure) =>
	measure.state === "measured" || measure.state === "not_running";
