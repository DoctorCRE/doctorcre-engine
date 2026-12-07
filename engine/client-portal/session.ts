import { timingSafeEqual } from "node:crypto";
import { EncryptJWT, errors, jwtDecrypt } from "jose";
import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { portalTransaction } from "./transaction.ts";

export type SessionKind = "client" | "preview";
export type PortalDatabaseTransaction = Parameters<
	Parameters<typeof portalTransaction>[3]
>[0];

export const cookieNames = {
	client: "__Host-doctorcre_portal",
	preview: "__Host-doctorcre_preview",
	form: "__Host-doctorcre_portal_form",
	handoff: "__Host-doctorcre_portal_handoff",
};

export function portalCookie(
	name: string,
	value: string,
	seconds: number,
	sameSite = "Lax",
) {
	return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=${sameSite}`;
}

export function readCookie(request: Request, name: string) {
	const prefix = `${name}=`;
	return request.headers
		.get("cookie")
		?.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(prefix))
		?.slice(prefix.length);
}

export const randomToken = (bytes: number) =>
	Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString(
		"base64url",
	);
export const isCredential = (value: unknown): value is string =>
	typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const encode = (value: string) => new TextEncoder().encode(value);
const sha256 = (value: string) =>
	crypto.subtle.digest("SHA-256", encode(value));
export const tokenDigest = async (value: string) =>
	Buffer.from(await sha256(value)).toString("hex");

export async function keyedDigest(
	secret: string,
	purpose: "address" | "ip" | "csrf",
	value: string,
) {
	const key = await crypto.subtle.importKey(
		"raw",
		encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return Buffer.from(
		await crypto.subtle.sign("HMAC", key, encode(`${purpose}\0${value}`)),
	).toString("hex");
}

const sealKey = async (secret: string) =>
	new Uint8Array(await sha256(`portal cookie\0${secret}`));

export async function sealCookie(
	secret: string,
	purpose: "form" | "handoff",
	data: { nonce: string; token?: string },
	seconds: number,
) {
	return new EncryptJWT(data)
		.setProtectedHeader({ alg: "dir", enc: "A256GCM" })
		.setAudience(purpose)
		.setExpirationTime(`${seconds}s`)
		.encrypt(await sealKey(secret));
}

export async function openCookie(
	request: Request,
	secret: string,
	purpose: "form" | "handoff",
) {
	const sealed = readCookie(request, cookieNames[purpose]);
	if (!sealed) return;
	const key = await sealKey(secret);
	try {
		const { payload } = await jwtDecrypt(sealed, key, {
			audience: purpose,
			keyManagementAlgorithms: ["dir"],
			contentEncryptionAlgorithms: ["A256GCM"],
			requiredClaims: ["exp"],
		});
		if (
			typeof payload.nonce === "string" &&
			/^[A-Za-z0-9_-]{22}$/.test(payload.nonce)
		)
			return { nonce: payload.nonce, token: payload.token };
	} catch (error) {
		if (!(error instanceof errors.JOSEError)) throw error;
	}
}

function validateForm(form: FormData) {
	const names = [...form.keys()];
	if (names.length === new Set(names).size) return form;
}

export async function readForm(request: Request) {
	if (
		request.headers.get("content-type")?.split(";")[0] !==
		"application/x-www-form-urlencoded"
	)
		return;
	try {
		return validateForm(await request.formData());
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
	}
}

export function portalResponse(body: Response, headers?: HeadersInit) {
	const result = new Response(body.body, body);
	result.headers.set("Cache-Control", "private, no-store");
	result.headers.set("X-Content-Type-Options", "nosniff");
	for (const [key, value] of new Headers(headers))
		result.headers.set(key, value);
	return result;
}

export function redirectPortal(location: string, cookie?: string) {
	const headers = new Headers({ Location: location });
	if (cookie) headers.set("Set-Cookie", cookie);
	return new Response(null, { status: 303, headers });
}

export type PortalSession = { kind: SessionKind; digest: string; csrf: string };

export async function readSession(
	request: Request,
	secret: string,
	kind: SessionKind,
): Promise<PortalSession | undefined> {
	const token = readCookie(request, cookieNames[kind]);
	if (!isCredential(token)) return;
	return {
		kind,
		digest: await tokenDigest(token),
		csrf: await keyedDigest(secret, "csrf", token),
	};
}

export async function validatePortalWrite(
	request: Request,
	origin: string,
	session: PortalSession,
) {
	if (
		request.headers.get("origin") !== origin ||
		request.headers.get("sec-fetch-site") !== "same-origin"
	)
		return Response.json({ error: "origin_refused" }, { status: 403 });
	const supplied =
		request.headers.get("x-portal-csrf") ??
		(await readForm(request.clone()))?.get("csrf");
	if (
		typeof supplied !== "string" ||
		supplied.length !== session.csrf.length ||
		Buffer.byteLength(supplied) !== session.csrf.length ||
		!timingSafeEqual(encode(supplied), encode(session.csrf))
	)
		return Response.json({ error: "csrf_refused" }, { status: 403 });
}

export function touchSession(
	db: PortalDatabaseTransaction,
	session: PortalSession,
) {
	return sql<{
		live: boolean;
	}>`select portal_touch_session(${session.kind}, ${session.digest}) as live`
		.execute(db)
		.then(({ rows }) => rows[0]?.live === true);
}

export async function signOut(
	request: Request,
	connection: string,
	origin: string,
	session: PortalSession,
) {
	const refused = await validatePortalWrite(request, origin, session);
	if (refused) return refused;
	await portalTransaction(connection, "client", null, (db) =>
		sql`select portal_revoke_session(${session.kind}, ${session.digest})`.execute(
			db,
		),
	);
	return redirectPortal(
		session.kind === "client" ? "/sign-in" : "/preview",
		portalCookie(cookieNames[session.kind], "", 0),
	);
}

export async function revokeAllClientSessions(
	connection: string,
	deal: string,
	party: string,
) {
	return nextTransaction(connection, "save", async (db) => {
		const enrollment = await db
			.selectFrom("portal_enrollment")
			.select("party_id")
			.where("deal_id", "=", deal)
			.where("party_id", "=", party)
			.executeTakeFirst();
		if (!enrollment) return false;
		await db
			.updateTable("portal_session")
			.set({ revoked_at: sql`statement_timestamp()` })
			.where("party_id", "=", party)
			.where("kind", "=", "client")
			.where("revoked_at", "is", null)
			.execute();
		return true;
	});
}

export const portalNotFound = () =>
	Response.json({ error: "not_found" }, { status: 404 });
