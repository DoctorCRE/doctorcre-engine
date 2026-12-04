import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalWebsite = (_ctx: PortalRouteContext) => portalNotFound();
export const portalWebsiteLink = (_ctx: PortalRouteContext) => portalNotFound();
export const websiteRedirect = (_slug: string): Promise<string | null> =>
	Promise.resolve(null);
