import { registerHooks } from "node:module";

type AppWorker = {
	fetch: (request: Request, env: object) => Promise<Response>;
};

const isAppWorker = (value: unknown): value is AppWorker =>
	typeof value === "object" &&
	value !== null &&
	"fetch" in value &&
	typeof value.fetch === "function";

const appJs = new URL("../app/js/", import.meta.url);
const generatedModule = /^\.\/ui-([a-z0-9-]+)\.generated\.js$/;

// The App Worker reaches browser code the Engine type check has no DOM for, so tests load it by URL.
// Its legacy shell imports App-built modules; Engine checks have no App build, so they load each one's source.
export async function loadAppWorker(): Promise<AppWorker> {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			const name =
				context.parentURL?.startsWith(appJs.href) &&
				generatedModule.exec(specifier)?.[1];
			return nextResolve(
				name
					? new URL(`../app/src/ui/js/${name}.ts`, import.meta.url).href
					: specifier,
				context,
			);
		},
	});
	try {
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
	} finally {
		hooks.deregister();
	}
}
