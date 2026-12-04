import "./notices.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalMessages = (_ctx: PortalRouteContext) => portalNotFound();
export const portalMessageLink = (_ctx: PortalRouteContext) => portalNotFound();
