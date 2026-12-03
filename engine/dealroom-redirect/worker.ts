type Env = { PRIMARY_ORIGIN?: string };

const BOOKMARK_PATHS = new Set([
	"/",
	"/index.html",
	"/deals",
	"/leads",
	"/leads.html",
	"/workspace",
	"/workspace.html",
	"/system-work.html",
	"/room.html",
	"/queue.html",
	"/auth/login",
	"/auth/reauth",
]);
const NO_STORE = { "Cache-Control": "no-store" };

export default {
	fetch(request: Request, env: Env) {
		const bookmarkMethod =
			request.method === "GET" || request.method === "HEAD";
		if (!bookmarkMethod || !BOOKMARK_PATHS.has(new URL(request.url).pathname)) {
			return new Response(null, { status: 404, headers: NO_STORE });
		}
		const origin = env.PRIMARY_ORIGIN ?? "https://app.doctorcre.com";
		return new Response(null, {
			status: 302,
			headers: { ...NO_STORE, Location: new URL("/deals", origin).href },
		});
	},
} satisfies ExportedHandler<Env>;
