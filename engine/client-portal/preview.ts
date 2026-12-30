import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import type { PortalContext } from "./router.ts";
import {
	cookieNames,
	isCredential,
	portalCookie,
	portalNotFound,
	randomToken,
	readForm,
	readSession,
	redirectPortal,
	tokenDigest,
} from "./session.ts";
import { portalTransaction } from "./transaction.ts";

const linkExpired = () =>
	Response.json({ error: "link_expired" }, { status: 410 });

/** PV-3. The router has already required the exact App Origin. */
export async function exchangePreview({ request, env }: PortalContext) {
	const form = await readForm(request);
	const grant = form?.get("grant");
	const section = form?.get("section");
	if (!isCredential(grant) || (section && section !== "website"))
		return portalNotFound();
	const prior = await readSession(
		request,
		env.PORTAL_SESSION_SECRET,
		"preview",
	);
	const token = randomToken(32);
	const [grantDigest, sessionDigest] = await Promise.all([
		tokenDigest(grant),
		tokenDigest(token),
	]);
	const redeemed = await portalTransaction(
		env.CLIENT_PORTAL_DATABASE.connectionString,
		"client",
		null,
		async (db) => {
			const { rows } = await sql<{ deal_id: string; seconds: number }>`
				select deal_id, floor(extract(epoch from expires_at - statement_timestamp()))::int as seconds
				from portal_redeem_preview(${grantDigest}, ${sessionDigest}, ${prior?.digest ?? null})`.execute(
				db,
			);
			return rows[0];
		},
	);
	if (!redeemed) return linkExpired();
	return redirectPortal(
		`/preview/deals/${redeemed.deal_id}${section ? "/website" : ""}`,
		portalCookie(cookieNames.preview, token, redeemed.seconds),
	);
}

/** PV-6. Partner sign-out revokes every preview minted from that partner session. */
export async function endPreviews(
	partnerSessionRef: string,
	connection?: string,
) {
	if (!connection) throw new Error("Portal preview database unavailable");
	await nextTransaction(connection, "save", (db) =>
		db
			.updateTable("portal_session")
			.set({ revoked_at: sql`statement_timestamp()` })
			.where("kind", "=", "preview")
			.where("partner_session_ref", "=", partnerSessionRef)
			.where("revoked_at", "is", null)
			.execute(),
	);
}
