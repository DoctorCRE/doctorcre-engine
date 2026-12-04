import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalProperties = (_ctx: PortalRouteContext) => portalNotFound();
export const portalReaction = (_ctx: PortalRouteContext) => portalNotFound();
