import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalTours = (_ctx: PortalRouteContext) => portalNotFound();
export const portalTourResponse = (_ctx: PortalRouteContext) =>
	portalNotFound();
