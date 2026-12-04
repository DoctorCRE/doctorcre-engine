import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { partnerPortalAccess } from "../deals/client-portal/access.ts";
import { partnerPortalMessages } from "../deals/client-portal/messages.ts";
import { partnerPortalRequests } from "../deals/client-portal/requests.ts";
import { partnerPortalSharing } from "../deals/client-portal/sharing.ts";
import { partnerPortalTours } from "../deals/client-portal/tours.ts";
import { partnerWebsiteParity } from "../deals/client-portal/websites-parity.ts";
import {
	type PartnerSessionEnv,
	partnerSignOut,
	requirePartnerSession,
} from "../partner-session.ts";
import { isUuid } from "../uuid.ts";
import { endPreviews } from "./preview.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import { revokeAllClientSessions } from "./session.ts";
import { websiteRedirect } from "./websites.ts";

export class ClientPortal extends WorkerEntrypoint<PortalBindings> {
	fetch(request: Request) {
		return routePortal(request, this.env, (work) => this.ctx.waitUntil(work));
	}

	endPreviews(partnerSessionRef: string) {
		return endPreviews(
			partnerSessionRef,
			this.env.DATABASE_WRITER?.connectionString,
		);
	}

	websiteRedirect(slug: string) {
		return websiteRedirect(
			this.env.CLIENT_PORTAL_DATABASE.connectionString,
			slug,
		);
	}
}

type PartnerPortalEnv = PartnerSessionEnv & {
	Bindings: {
		DATABASE_WRITER?: { connectionString: string };
		CLIENT_PORTAL_ORIGIN?: string;
		DEAL_DOCUMENTS?: R2Bucket;
	};
};

export const partnerPortal = new Hono<PartnerPortalEnv>();
partnerPortal.onError((_error, c) =>
	c.json({ error: "portal_unavailable" }, 503),
);
partnerPortal.post("/auth/signout", requirePartnerSession, async (c) => {
	const partnerSessionRef = c.get("partnerSession").id;
	const response = await partnerSignOut(c);
	if (response.status === 303) {
		await endPreviews(
			partnerSessionRef,
			c.env.DATABASE_WRITER?.connectionString,
		).catch(() => {
			console.warn("Portal preview revocation unavailable");
		});
	}
	return response;
});
const dealPath = "/api/engine/deals/:deal/client-portal";
partnerPortal.use(`${dealPath}/*`, requirePartnerSession);
partnerPortal.post(
	`${dealPath}/contacts/:party/sign-out-everywhere`,
	async (c) => {
		const { deal, party } = c.req.param();
		if (!isUuid(deal) || !isUuid(party))
			return c.json({ error: "not_found" }, 404);
		const connection = c.env.DATABASE_WRITER?.connectionString;
		if (!connection) return c.json({ error: "portal_unavailable" }, 503);
		return (await revokeAllClientSessions(connection, deal, party))
			? c.body(null, 204)
			: c.json({ error: "not_found" }, 404);
	},
);
partnerPortal.post(`${dealPath}/preview`, partnerPortalAccess);
partnerPortal.all(`${dealPath}/sharing/*`, partnerPortalSharing);
partnerPortal.all(`${dealPath}/requests/*`, partnerPortalRequests);
partnerPortal.all(`${dealPath}/tours/*`, partnerPortalTours);
partnerPortal.all(`${dealPath}/messages/*`, partnerPortalMessages);

partnerPortal.get(`${dealPath}/websites/:revision`, partnerWebsiteParity);
partnerPortal.get(
	`${dealPath}/websites/:revision/photos/:photo`,
	partnerWebsiteParity,
);
partnerPortal.post(`${dealPath}/websites/:revision`, partnerWebsiteParity);
