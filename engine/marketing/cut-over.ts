export function publisherFor({
	engine_publishes_from,
	scheduled_at,
}: {
	engine_publishes_from: string | null;
	scheduled_at: string;
}): "direct" | "blotato" {
	if (engine_publishes_from === null) return "blotato";
	const delta = Date.parse(scheduled_at) - Date.parse(engine_publishes_from);
	if (delta !== 0) return delta > 0 ? "direct" : "blotato";

	// Date.parse drops sub-millisecond precision that PostgreSQL keeps.
	const fraction = (time: string) =>
		(time.match(/\.(\d+)/)?.[1] ?? "").replace(/0+$/, "");
	return fraction(scheduled_at) >= fraction(engine_publishes_from)
		? "direct"
		: "blotato";
}
