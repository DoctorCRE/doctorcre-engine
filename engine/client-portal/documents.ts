import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalDocuments = (_ctx: PortalRouteContext) => portalNotFound();
export const portalFile = (_ctx: PortalRouteContext) => portalNotFound();
