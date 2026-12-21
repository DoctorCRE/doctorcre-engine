import { createHash, timingSafeEqual } from "node:crypto";

export const DOOR_HEADER = "x-doctorcre-door";
export const INTERNAL_DOOR_ORIGIN = "https://internal.doctorcre.invalid";

type AppDoorEnv = {
	APP_DOOR_KEY?: string | undefined;
	PARTNER_APP_ORIGIN?: string | undefined;
	CLIENT_PORTAL_ORIGIN?: string | undefined;
	MARKETING_INQUIRY_ORIGIN?: string | undefined;
};

type AppDoorRouters = {
	partner: (request: Request) => Response | Promise<Response>;
	portal: (request: Request) => Response | Promise<Response>;
	inquiry: (request: Request) => Response | Promise<Response>;
	internal: (request: Request) => Response | Promise<Response>;
};

const notFound = () => new Response("Not found", { status: 404 });
const sha256 = (value: string) => createHash("sha256").update(value).digest();

function matchOrigin(
	origin: string,
	env: AppDoorEnv,
): keyof AppDoorRouters | null {
	if (origin === "null") return null;
	if (origin === INTERNAL_DOOR_ORIGIN) return "internal";
	if (env.PARTNER_APP_ORIGIN?.trim() && origin === env.PARTNER_APP_ORIGIN)
		return "partner";
	if (env.CLIENT_PORTAL_ORIGIN?.trim() && origin === env.CLIENT_PORTAL_ORIGIN)
		return "portal";
	if (
		env.MARKETING_INQUIRY_ORIGIN?.trim() &&
		origin === env.MARKETING_INQUIRY_ORIGIN
	)
		return "inquiry";
	return null;
}

export function routeAppDoor(
	request: Request,
	env: AppDoorEnv | undefined,
	routers: AppDoorRouters,
): Response | Promise<Response> | null {
	const origin = new URL(request.url).origin;
	const supplied = request.headers.get(DOOR_HEADER);
	if (supplied === null)
		return origin === INTERNAL_DOOR_ORIGIN ? notFound() : null;
	if (
		!env ||
		!supplied ||
		!env.APP_DOOR_KEY?.trim() ||
		!timingSafeEqual(sha256(env.APP_DOOR_KEY), sha256(supplied))
	)
		return notFound();
	const target = matchOrigin(origin, env);
	if (!target) return notFound();
	const headers = new Headers(request.headers);
	headers.delete(DOOR_HEADER);
	return routers[target](new Request(request, { headers }));
}
