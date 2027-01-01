import { isUuid } from "../uuid.ts";
import {
	type PortalObject,
	portalDocuments,
	portalFile,
	streamPortalObject,
} from "./documents.ts";
import { portalHome } from "./home.ts";
import { portalMessageLink, portalMessages } from "./messages.ts";
import { exchangePreview } from "./preview.ts";
import { portalProperties, portalReaction } from "./properties.ts";
import {
	cookieNames,
	type PortalDatabaseTransaction,
	type PortalSession,
	portalCookie,
	portalNotFound,
	portalResponse,
	readSession,
	redirectPortal,
	signOut,
	touchSession,
	validatePortalWrite,
} from "./session.ts";
import {
	confirmSignIn,
	landSignIn,
	requestSignIn,
	type SignInBindings,
	signInForm,
} from "./sign-in.ts";
import { portalTourPacket, portalTourResponse, portalTours } from "./tours.ts";
import { portalTransaction } from "./transaction.ts";
import { portalUpload } from "./uploads.ts";
import {
	portalPresentationMedia,
	portalWebsite,
	portalWebsiteFile,
	portalWebsiteLink,
	portalWebsitePhoto,
	portalWebsiteSelection,
	portalWebsiteSignOut,
	portalWebsiteStatus,
	previewSelectionRefused,
	refuseWebsiteSelection,
} from "./websites.ts";

export type PortalBindings = SignInBindings & {
	PARTNER_APP_ORIGIN: string;
	DATABASE_WRITER?: { connectionString: string };
	DEAL_DOCUMENTS?: R2Bucket;
};

export type PortalContext = {
	request: Request;
	url: URL;
	env: PortalBindings;
	waitUntil: (work: Promise<void>) => void;
};

export type PortalRouteContext = PortalContext & {
	db: PortalDatabaseTransaction;
	session: PortalSession;
	party: string;
	viewerName?: string | null;
	deal: string | undefined;
	id: string | undefined;
};

type PortalResult =
	| Response
	| PortalObject
	/** Storage work that waits until the database transaction has ended. */
	| (() => Promise<Response>)
	| { response: Response; afterCommit: () => Promise<void> };
type Handler = (
	ctx: PortalRouteContext,
) => PortalResult | Promise<PortalResult>;
type Route =
	| {
			method: "GET" | "POST" | "PUT";
			pattern: RegExp;
			handler: Handler;
			csrfAliases?: readonly string[];
			endsSession?: true;
	  }
	| { method: "POST"; pattern: RegExp; upload: typeof portalUpload };

const uuid = "([0-9a-fA-F-]{36})";
const dealPath = `/deals/${uuid}`;
const websiteSignOut = new RegExp(`^${dealPath}/website/auth/logout$`);
const websiteSelection = new RegExp(`^${dealPath}/website/api/selection$`);

const routes: Route[] = [
	{ method: "GET", pattern: /^\/$/, handler: portalHome },
	{ method: "GET", pattern: new RegExp(`^${dealPath}$`), handler: portalHome },
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/documents$`),
		handler: portalDocuments,
	},
	{
		method: "GET",
		pattern: new RegExp(`^/files/${uuid}$`),
		handler: portalFile,
	},
	{
		method: "POST",
		pattern: new RegExp(`^${dealPath}/requests/${uuid}/upload$`),
		upload: portalUpload,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/properties$`),
		handler: portalProperties,
	},
	{
		method: "POST",
		pattern: new RegExp(`^${dealPath}/properties/${uuid}/reaction$`),
		handler: portalReaction,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/tours$`),
		handler: portalTours,
	},
	{
		method: "POST",
		pattern: new RegExp(`^${dealPath}/tours/${uuid}/response$`),
		handler: portalTourResponse,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/website$`),
		handler: portalWebsite,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/website/photos/${uuid}$`),
		handler: portalWebsitePhoto,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/website/auth/status$`),
		handler: portalWebsiteStatus,
	},
	{
		method: "POST",
		pattern: websiteSignOut,
		handler: portalWebsiteSignOut,
		csrfAliases: ["x-csrf-token"],
		endsSession: true,
	},
	{
		method: "GET",
		pattern: websiteSelection,
		handler: portalWebsiteSelection,
	},
	{
		method: "PUT",
		pattern: websiteSelection,
		handler: refuseWebsiteSelection,
		csrfAliases: ["x-csrf-token", "x-vital-csrf"],
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/website/.*$`),
		handler: portalWebsiteFile,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/tours/${uuid}/packet$`),
		handler: portalTourPacket,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/media/${uuid}$`),
		handler: portalPresentationMedia,
	},
	{
		method: "GET",
		pattern: new RegExp(`^/w/${uuid}$`),
		handler: portalWebsiteLink,
	},
	{
		method: "GET",
		pattern: new RegExp(`^${dealPath}/messages$`),
		handler: portalMessages,
	},
	{
		method: "POST",
		pattern: new RegExp(`^${dealPath}/messages$`),
		handler: portalMessages,
	},
	{
		method: "GET",
		pattern: new RegExp(`^/m/${uuid}$`),
		handler: portalMessageLink,
	},
];

function matchRoute(method: string, resource: string) {
	for (const route of routes) {
		if (method !== route.method) continue;
		const match = route.pattern.exec(resource);
		if (!match?.slice(1).every(isUuid)) continue;
		const [, first, second] = match;
		const [deal, id] = resource.startsWith("/deals/")
			? [first, second]
			: [undefined, first];
		return { route, deal, id };
	}
}

/** Original client sites send the session's CSRF token under their own header names. */
function withPortalCsrf(request: Request, aliases: readonly string[] = []) {
	const alias = aliases.find((name) => request.headers.has(name));
	if (!alias || request.headers.has("x-portal-csrf")) return request;
	const headers = new Headers(request.headers);
	headers.set("x-portal-csrf", request.headers.get(alias) ?? "");
	return new Request(request.url, { method: request.method, headers });
}

export async function routePortal(
	request: Request,
	env: PortalBindings,
	waitUntil: PortalContext["waitUntil"],
	siteverify?: typeof fetch,
) {
	const url = new URL(request.url);
	const context = { request, url, env, waitUntil };
	const response =
		url.origin === env.CLIENT_PORTAL_ORIGIN
			? await dispatch(context, siteverify).catch(() => {
					console.warn("Portal request unavailable");
					return Response.json(
						{ error: "portal_unavailable" },
						{ status: 503 },
					);
				})
			: portalNotFound();
	const head =
		request.method === "HEAD" ? new Response(null, response) : response;
	return portalResponse(head, {
		"Referrer-Policy": url.pathname.startsWith("/l/")
			? "no-referrer"
			: "strict-origin",
		...(url.pathname.startsWith("/l/") ? { "Cache-Control": "no-store" } : {}),
	});
}

async function dispatch(context: PortalContext, siteverify?: typeof fetch) {
	const { request, url, env, waitUntil } = context;
	const path = url.pathname;
	const method = request.method === "HEAD" ? "GET" : request.method;
	if (path === "/sign-in") {
		if (method === "GET") return signInForm(env, url);
		if (method === "POST")
			return requestSignIn(request, env, waitUntil, siteverify);
	}
	if (path === "/confirm" && (method === "GET" || method === "POST"))
		return confirmSignIn(request, env);
	if (
		path.startsWith("/l/") &&
		method === "GET" &&
		!path.slice(3).includes("/")
	)
		return landSignIn(path.slice(3), env);
	if (path === "/preview/exchange" && method === "POST") {
		if (request.headers.get("origin") !== env.PARTNER_APP_ORIGIN)
			return Response.json({ error: "origin_refused" }, { status: 403 });
		return exchangePreview(context);
	}

	const kind =
		path === "/preview" || path.startsWith("/preview/") ? "preview" : "client";
	const resource =
		kind === "preview" ? path.slice("/preview".length) || "/" : path;
	const connection = env.CLIENT_PORTAL_DATABASE.connectionString;
	if (
		method === "POST" &&
		kind === "preview" &&
		resource !== "/exit" &&
		!websiteSignOut.test(resource)
	)
		return Response.json({ error: "preview_read_only" }, { status: 403 });
	if (method === "PUT" && kind === "preview" && websiteSelection.test(resource))
		return previewSelectionRefused();

	if (method === "POST" && (path === "/sign-out" || path === "/preview/exit")) {
		const session = await readSession(request, env.PORTAL_SESSION_SECRET, kind);
		return session
			? signOut(request, connection, env.CLIENT_PORTAL_ORIGIN, session)
			: portalNotFound();
	}

	const matched = matchRoute(method, resource);
	if (!matched) return portalNotFound();
	const { route, deal, id } = matched;
	const session = await readSession(request, env.PORTAL_SESSION_SECRET, kind);
	const ended = () =>
		kind === "preview"
			? Response.json(
					{ error: "not_found", message: "This preview ended" },
					{ status: 404 },
				)
			: redirectPortal(
					`/sign-in${resource.match(/^\/(?:w|m)\//) && id ? `?next=${id}` : ""}`,
					portalCookie(cookieNames.client, "", 0),
				);
	if (!session) return ended();
	const write =
		"csrfAliases" in route
			? withPortalCsrf(request, route.csrfAliases)
			: request;
	if (method !== "GET") {
		const refused = await validatePortalWrite(
			write,
			env.CLIENT_PORTAL_ORIGIN,
			session,
		);
		if (refused) return refused;
	}
	if ("upload" in route)
		return route.upload({ ...context, session, deal, id }, ended);
	if (
		kind === "preview" &&
		!(await portalTransaction(connection, "client", null, (db) =>
			touchSession(db, session),
		))
	)
		return ended();
	const result = await portalTransaction(
		connection,
		kind,
		session.digest,
		async (db) => {
			if (kind === "client" && !(await touchSession(db, session)))
				return ended();
			const identity = await db
				.selectFrom("portal_identity")
				.select(["party_id", "name"])
				.executeTakeFirst();
			if (!identity?.party_id) return ended();
			return route.handler({
				...context,
				db,
				session,
				party: identity.party_id,
				viewerName: identity.name,
				deal,
				id,
			});
		},
	);
	const response =
		result instanceof Response
			? result
			: typeof result === "function"
				? await result()
				: "response" in result
					? result.response
					: await streamPortalObject(
							request,
							result.bucket,
							result.key,
							result,
						);
	if ("endsSession" in route && response.ok) {
		const signedOut = await signOut(
			write,
			connection,
			env.CLIENT_PORTAL_ORIGIN,
			session,
		);
		response.headers.set(
			"Set-Cookie",
			signedOut.headers.get("Set-Cookie") ?? "",
		);
	}
	if (method === "GET" && response.ok)
		response.headers.set("X-Portal-CSRF", session.csrf);
	if ("afterCommit" in result)
		waitUntil(
			result.afterCommit().catch(() => {
				console.warn("Portal notice unavailable");
			}),
		);
	return response;
}
