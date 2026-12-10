import { EncryptJWT, errors, jwtDecrypt } from "jose";
import { z } from "zod";
import {
	portalCookie,
	randomToken,
	readCookie,
} from "../../client-portal/session.ts";

const cookieName = "__Host-inquiry_form";
const formSeconds = 1800;
const audience = "inquiry_form";

const nonceShape = /^[A-Za-z0-9_-]{22}$/;
const sealedOffer = z.object({
	slug: z.string(),
	label: z.string(),
	ask: z.string(),
});
const sealed = z.object({
	nonce: z.string().regex(nonceShape),
	submission_id: z.uuid({ version: "v4" }),
	code: z.string(),
	offer: sealedOffer.optional(),
});
export type InquiryForm = z.infer<typeof sealed>;

const sealKey = async (secret: string) =>
	new Uint8Array(
		await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(`inquiry form\0${secret}`),
		),
	);

export async function issueForm(
	secret: string,
	code: string,
	offer?: InquiryForm["offer"],
) {
	const form: InquiryForm = {
		nonce: randomToken(16),
		submission_id: crypto.randomUUID(),
		code,
		...(offer ? { offer } : {}),
	};
	const value = await new EncryptJWT(form)
		.setProtectedHeader({ alg: "dir", enc: "A256GCM" })
		.setAudience(audience)
		.setExpirationTime(`${formSeconds}s`)
		.encrypt(await sealKey(secret));
	return {
		form,
		cookie: portalCookie(cookieName, value, formSeconds, "Strict"),
	};
}

export async function openForm(request: Request, secret: string) {
	const value = readCookie(request, cookieName);
	if (!value) return;
	try {
		const { payload } = await jwtDecrypt(value, await sealKey(secret), {
			audience,
			keyManagementAlgorithms: ["dir"],
			contentEncryptionAlgorithms: ["A256GCM"],
			requiredClaims: ["exp"],
		});
		return sealed.safeParse(payload).data;
	} catch (error) {
		if (!(error instanceof errors.JOSEError)) throw error;
	}
}

export const clearedForm = portalCookie(cookieName, "", 0, "Strict");
