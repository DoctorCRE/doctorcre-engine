type AppWorker = {
	fetch: (request: Request, env: object) => Promise<Response>;
};

const isAppWorker = (value: unknown): value is AppWorker =>
	typeof value === "object" &&
	value !== null &&
	"fetch" in value &&
	typeof value.fetch === "function";

// The App Worker reaches browser code the Engine type check has no DOM for, so tests load it by URL.
export async function loadAppWorker(): Promise<AppWorker> {
	const module: unknown = await import(
		new URL("../app/src/worker.ts", import.meta.url).href
	);
	const worker =
		typeof module === "object" && module !== null && "default" in module
			? module.default
			: undefined;
	if (!isAppWorker(worker))
		throw new Error("The App Worker module has no fetch handler.");
	return worker;
}
