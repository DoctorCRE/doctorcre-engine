import "./file-check.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const portalUpload = (_ctx: PortalRouteContext) => portalNotFound();
