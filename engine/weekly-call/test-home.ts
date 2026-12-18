import { registerHooks } from "node:module";

// Home reads through its session fetch; a test answers that fetch with Engine routes.
const session = new URL(
	"../../app/src/ui/home/ui-private-session.generated.js",
	import.meta.url,
).href;
registerHooks({
	resolve: (specifier, context, next) =>
		next(
			specifier === session
				? "data:text/javascript,export const sessionFetch = (...args) => fetch(...args)"
				: specifier,
			context,
		),
});

export const { readDocStrip, readRankedDesk } = await import(
	"../../app/src/ui/home/doc-work-client.ts"
);
