import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { isUuid } from "../uuid.ts";
import { type PortalMailSenderBindings, sendSignInMail } from "./mail.ts";
import { settlePortalMail } from "./mail-delivery.ts";
import {
	cookieNames,
	isCredential,
	keyedDigest,
	openCookie,
	portalCookie,
	randomToken,
	readForm,
	redirectPortal,
	sealCookie,
	tokenDigest,
} from "./session.ts";
import { portalTransaction } from "./transaction.ts";
import { turnstileAction, verifyTurnstile } from "./turnstile.ts";

export type SignInBindings = PortalMailSenderBindings & {
	CLIENT_PORTAL_ORIGIN: string;
	CLIENT_PORTAL_DATABASE: { connectionString: string };
	DATABASE_WRITER?: { connectionString: string };
	PORTAL_TURNSTILE_SITE_KEY: string;
	PORTAL_TURNSTILE_SECRET: string;
	PORTAL_SESSION_SECRET: string;
	PORTAL_SIGN_IN_LIMIT: Pick<RateLimit, "limit">;
	PORTAL_MAIL: Pick<SendEmail, "send">;
};

const formSeconds = 600;
const linkSeconds = 900;
const sessionSeconds = 7 * 24 * 3600;
const challengeFailed = () =>
	Response.json({ error: "challenge_failed" }, { status: 422 });
const originRefused = () =>
	Response.json({ error: "origin_refused" }, { status: 403 });
const linkExpired = () =>
	Response.json({ error: "link_expired" }, { status: 410 });

export async function signInForm(env: SignInBindings, url: URL) {
	const nonce = randomToken(16);
	const sealed = await sealCookie(
		env.PORTAL_SESSION_SECRET,
		"form",
		{ nonce },
		formSeconds,
	);
	const next = url.searchParams.get("next");
	return Response.json(
		{
			nonce,
			siteKey: env.PORTAL_TURNSTILE_SITE_KEY,
			action: turnstileAction,
			next: isUuid(next) ? next : "",
		},
		{
			headers: {
				"Set-Cookie": portalCookie(
					cookieNames.form,
					sealed,
					formSeconds,
					"Strict",
				),
			},
		},
	);
}

export async function requestSignIn(
	request: Request,
	env: SignInBindings,
	waitUntil: (work: Promise<void>) => void,
	siteverify?: typeof fetch,
) {
	if (request.headers.get("origin") !== env.CLIENT_PORTAL_ORIGIN)
		return originRefused();
	const ip = request.headers.get("cf-connecting-ip") ?? "";
	const ipDigest = await keyedDigest(env.PORTAL_SESSION_SECRET, "ip", ip);
	if (!(await env.PORTAL_SIGN_IN_LIMIT.limit({ key: ipDigest })).success)
		return Response.json({ error: "rate_limited" }, { status: 429 });

	const cookie = await openCookie(request, env.PORTAL_SESSION_SECRET, "form");
	const form = await readForm(request);
	const token = form?.get("cf-turnstile-response");
	if (
		!cookie ||
		cookie.nonce !== form?.get("nonce") ||
		typeof token !== "string" ||
		!token ||
		token.length > 2048
	)
		return challengeFailed();
	if (
		!(await verifyTurnstile(
			{
				secret: env.PORTAL_TURNSTILE_SECRET,
				token,
				ip,
				nonce: cookie.nonce,
				hostname: new URL(env.CLIENT_PORTAL_ORIGIN).hostname,
			},
			siteverify,
		))
	)
		return challengeFailed();

	const email = form.get("email");
	const next = form.get("next");
	if (
		typeof email !== "string" ||
		email.length > 254 ||
		!/^[^\s@]+@[^\s@]+$/.test(email.trim())
	)
		return Response.json({ error: "invalid_request" }, { status: 400 });

	waitUntil(
		issueAndSend(
			env,
			email.trim().toLowerCase(),
			token,
			ipDigest,
			isUuid(next) ? next : null,
		).catch(() => {
			console.warn("Portal sign-in delivery unavailable");
		}),
	);
	return Response.json(
		{
			message:
				"If this email is linked to a portal, we'll send you a sign-in link.",
		},
		{ status: 202 },
	);
}

async function issueAndSend(
	env: SignInBindings,
	email: string,
	challenge: string,
	ipDigest: string,
	destination: string | null,
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) throw new Error("Portal mail writer unavailable");
	const token = randomToken(32);
	const [addressDigest, challengeDigest, digest] = await Promise.all([
		keyedDigest(env.PORTAL_SESSION_SECRET, "address", email),
		tokenDigest(challenge),
		tokenDigest(token),
	]);
	const delivery = await portalTransaction(
		env.CLIENT_PORTAL_DATABASE.connectionString,
		"client",
		null,
		async (db) => {
			const { rows } = await sql<{
				delivery_address: string;
				party_id: string;
			}>`
			select delivery_address, party_id from portal_issue_sign_in(
				${email}, ${addressDigest}, ${challengeDigest}, ${ipDigest}, ${digest}, ${destination}::uuid
			) limit 1`.execute(db);
			return rows[0];
		},
	);
	if (!delivery) return;
	const partner = await soleOwnerName(writer, delivery.party_id).catch(() => {
		console.warn("Portal sign-in partner name unavailable");
		return null;
	});
	const { id } = await nextTransaction(writer, "save", (tx) =>
		tx
			.insertInto("portal_mail_delivery")
			.values({
				party_id: delivery.party_id,
				email_address: delivery.delivery_address,
				kind: "sign_in",
			})
			.returning("id")
			.executeTakeFirstOrThrow(),
	);
	const send = async () =>
		sendSignInMail(
			env.PORTAL_MAIL,
			env.CLIENT_PORTAL_ORIGIN,
			delivery.delivery_address,
			token,
			partner,
			env,
		);
	const { status } = await settlePortalMail(writer, id, send());
	if (status === "failed") throw new Error("Portal sign-in mail unavailable");
}

/** The portal login cannot see deal owners, so the writer reads them, only for the party just issued a link. */
async function soleOwnerName(writer: string, party: string) {
	return nextTransaction(writer, "job", async (tx) => {
		const { rows } = await sql<{ name: string | null }>`
			select min(nullif(btrim(p.name), '')) as name
			from portal_enrollment e
			join deal d on d.id = e.deal_id
			join party p on p.id = d.owner_user_id
			where e.party_id = ${party} and e.revoked_at is null
			having count(distinct d.owner_user_id) = 1`.execute(tx);
		return rows[0]?.name ?? null;
	});
}

export async function landSignIn(token: string, env: SignInBindings) {
	if (!isCredential(token)) {
		const expired = linkExpired();
		expired.headers.set("Referrer-Policy", "no-referrer");
		return expired;
	}
	const sealed = await sealCookie(
		env.PORTAL_SESSION_SECRET,
		"handoff",
		{ token, nonce: randomToken(16) },
		linkSeconds,
	);
	const response = redirectPortal(
		"/confirm",
		portalCookie(cookieNames.handoff, sealed, linkSeconds),
	);
	response.headers.set("Referrer-Policy", "no-referrer");
	return response;
}

export async function confirmSignIn(request: Request, env: SignInBindings) {
	if (
		request.method === "POST" &&
		request.headers.get("origin") !== env.CLIENT_PORTAL_ORIGIN
	)
		return originRefused();
	const handoff = await openCookie(
		request,
		env.PORTAL_SESSION_SECRET,
		"handoff",
	);
	if (!handoff || !isCredential(handoff.token)) return linkExpired();
	if (request.method !== "POST") return Response.json({ nonce: handoff.nonce });

	const form = await readForm(request);
	if (form?.get("nonce") !== handoff.nonce) return linkExpired();
	const session = randomToken(32);
	const [linkDigest, sessionDigest] = await Promise.all([
		tokenDigest(handoff.token),
		tokenDigest(session),
	]);
	const result = await portalTransaction(
		env.CLIENT_PORTAL_DATABASE.connectionString,
		"client",
		null,
		async (db) => {
			const { rows } = await sql<{ destination: string | null }>`
			select destination from portal_redeem_sign_in(${linkDigest}, ${sessionDigest})`.execute(
				db,
			);
			return rows[0];
		},
	);
	const response = result
		? redirectPortal(
				result.destination ? `/?next=${result.destination}` : "/",
				portalCookie(cookieNames.client, session, sessionSeconds),
			)
		: linkExpired();
	response.headers.append(
		"Set-Cookie",
		portalCookie(cookieNames.handoff, "", 0),
	);
	return response;
}
