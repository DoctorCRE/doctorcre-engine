import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalHome = ({ deal }: PortalRouteContext) =>
	deal ? portalNotFound() : Response.json({});
