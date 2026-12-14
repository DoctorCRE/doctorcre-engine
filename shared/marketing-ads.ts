// Spend is read from Meta every 15 minutes, so an hour without a reading means four missed reads.
export const spendFreshForMs = 60 * 60_000;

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
	now,
}: {
	activated_at: string | null;
	final_at: string | null;
	read_at: string | null;
	now: Date;
}): SpendMeasure {
	if (activated_at === null) return { state: "not_running" };
	const stale = now.getTime() - spendFreshForMs;
	if (read_at === null)
		return Date.parse(activated_at) > stale
			? { state: "first_read_due", activated_at }
			: { state: "unavailable", since: activated_at };
	const read = Date.parse(read_at);
	// A reading taken after the ad stopped delivering is its final spend.
	const final = final_at !== null && read >= Date.parse(final_at);
	return read > stale || final
		? { state: "measured", read_at }
		: { state: "unavailable", since: read_at };
}

export const spendKnown = (measure: SpendMeasure) =>
	measure.state === "measured" || measure.state === "not_running";
