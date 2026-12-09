import { Buffer } from "node:buffer";
import {
	createCipheriv,
	createECDH,
	ECDH,
	hkdfSync,
	randomBytes,
} from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { failureKind } from "../failure.ts";
import { isPushEndpoint } from "./devices.ts";
import type { PhoneDelivery, PushOutcome } from "./outbox.ts";

export type PushConfigBindings = {
	PARTNER_APP_ORIGIN?: string;
	PHONE_PUSH_VAPID_PUBLIC_KEY?: string;
	PHONE_PUSH_VAPID_PRIVATE_KEY?: string;
	PHONE_PUSH_VAPID_SUBJECT?: string;
	PHONE_PUSH_VAPID_KEY_VERSION?: string;
};

export async function phonePushConfig(bindings: PushConfigBindings) {
	const {
		PARTNER_APP_ORIGIN: origin,
		PHONE_PUSH_VAPID_PUBLIC_KEY: publicKey,
		PHONE_PUSH_VAPID_PRIVATE_KEY: privateKey,
		PHONE_PUSH_VAPID_SUBJECT: subject,
		PHONE_PUSH_VAPID_KEY_VERSION: keyVersion = "v1",
	} = bindings;
	if (!origin || !publicKey || !privateKey || !subject) return null;
	if (
		!/^B[A-Za-z0-9_-]{86}$/.test(publicKey) ||
		!/^[A-Za-z0-9_-]{43}$/.test(privateKey) ||
		!/^[A-Za-z0-9_-]{1,32}$/.test(keyVersion) ||
		!/^https:\/\/[^/?#\s]+$/.test(origin) ||
		!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(subject)
	)
		throw new Error("push_config_invalid");
	const raw = Buffer.from(publicKey, "base64url");
	const pair = createECDH("prime256v1");
	pair.setPrivateKey(Buffer.from(privateKey, "base64url"));
	if (!raw.equals(pair.getPublicKey())) throw new Error("push_config_invalid");
	const signingKey = await importJWK(
		{
			kty: "EC",
			crv: "P-256",
			d: privateKey,
			x: raw.subarray(1, 33).toString("base64url"),
			y: raw.subarray(33).toString("base64url"),
		},
		"ES256",
	);
	return { origin, keyVersion, publicKey, subject, signingKey };
}
type PushConfig = NonNullable<Awaited<ReturnType<typeof phonePushConfig>>>;

export function isSubscriptionKey(value: string) {
	try {
		ECDH.convertKey(Buffer.from(value, "base64url"), "prime256v1");
		return true;
	} catch (error) {
		console.warn("Phone push subscription key invalid", {
			kind: failureKind(error),
		});
		return false;
	}
}

function encryptPush(job: PhoneDelivery) {
	const recipient = Buffer.from(job.p256dh, "base64url");
	const ecdh = createECDH("prime256v1");
	const sender = ecdh.generateKeys();
	const secret = ecdh.computeSecret(recipient);
	const ikm = Buffer.from(
		hkdfSync(
			"sha256",
			secret,
			Buffer.from(job.auth, "base64url"),
			Buffer.concat([Buffer.from("WebPush: info\0"), recipient, sender]),
			32,
		),
	);
	const salt = randomBytes(16);
	const key = Buffer.from(
		hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16),
	);
	const nonce = Buffer.from(
		hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12),
	);
	const cipher = createCipheriv("aes-128-gcm", key, nonce);
	const payload = Buffer.from(
		JSON.stringify({
			schema_version: "web-push.v1",
			notification_id: job.id,
			target_ref: job.target_ref,
			...(job.portal_notice && { portal_notice: job.portal_notice }),
			// The phone shows fixed wording; nothing about the prospect leaves the Engine.
			...(job.marketing_inquiry && { notice: "marketing_inquiry" }),
		}),
	);
	// RFC 8291 uses one RFC 8188 record with a 4,096-byte record size.
	return Buffer.concat([
		salt,
		Buffer.of(0, 0, 16, 0, sender.length),
		sender,
		cipher.update(payload),
		cipher.update(Buffer.of(2)),
		cipher.final(),
		cipher.getAuthTag(),
	]);
}

export async function sendPhonePush(
	config: PushConfig,
	job: PhoneDelivery,
	now: Date,
	http: typeof fetch = fetch,
): Promise<PushOutcome> {
	if (!isPushEndpoint(job.endpoint)) return { kind: "failed" };
	let request: Request;
	try {
		const authorization = await new SignJWT({ sub: config.subject })
			.setProtectedHeader({ alg: "ES256" })
			.setAudience(new URL(job.endpoint).origin)
			.setExpirationTime(Math.floor(now.getTime() / 1000) + 3600)
			.sign(config.signingKey);
		request = new Request(job.endpoint, {
			method: "POST",
			redirect: "manual",
			headers: {
				authorization: `vapid t=${authorization}, k=${config.publicKey}`,
				"content-encoding": "aes128gcm",
				"content-type": "application/octet-stream",
				ttl: "300",
				topic: job.id.replaceAll("-", ""),
			},
			body: encryptPush(job),
		});
	} catch {
		return { kind: "failed" };
	}
	try {
		const response = await http(request, {
			signal: AbortSignal.timeout(10_000),
		});
		const { status } = response;
		const retry = response.headers.get("Retry-After");
		await response.body?.cancel().catch((error) => {
			console.warn("Phone push response cleanup failed", {
				kind: failureKind(error),
			});
		});
		if (status >= 300 && status < 400) return { kind: "failed" };
		if (response.ok) return { kind: "accepted" };
		if (status === 404 || status === 410) return { kind: "gone" };
		if (status === 429 || status >= 500) {
			const delay =
				retry && /^\d+$/.test(retry)
					? Number(retry) * 1000
					: Date.parse(retry ?? "") - now.getTime();
			return {
				kind: "retry",
				afterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0,
			};
		}
		return { kind: "failed" };
	} catch (error) {
		console.warn("Phone push transport failed", { kind: failureKind(error) });
		return { kind: "unknown" };
	}
}
