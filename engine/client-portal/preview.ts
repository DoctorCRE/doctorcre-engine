import type { PortalContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export const exchangePreview = (_ctx: PortalContext) => portalNotFound();
export const endPreviews = (
	_partnerSessionRef: string,
	_connection?: string,
): Promise<void> => Promise.resolve();
