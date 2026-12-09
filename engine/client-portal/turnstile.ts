import { z } from "zod";
import { failureKind } from "../failure.ts";

export const turnstileAction = "portal_magic_link";

const proof = z.object({
	success: z.literal(true),
	hostname: z.string(),
	action: z.string(),
	cdata: z.string(),
});

export async function verifyTurnstile(
	input: {
		secret: string;
		token: string;
		ip: string;
		hostname: string;
		nonce: string;
		action?: string;
		idempotencyKey?: string;
	},
	send = fetch,
): Promise<boolean> {
	try {
		const response = await send(
			"https://challenges.cloudflare.com/turnstile/v0/siteverify",
			{
				method: "POST",
				signal: AbortSignal.timeout(5_000),
				body: new URLSearchParams({
					secret: input.secret,
					response: input.token,
					remoteip: input.ip,
					idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
				}),
			},
		);
		if (!response.ok) return false;
		const result = proof.safeParse(await response.json());
		return (
			result.success &&
			result.data.hostname === input.hostname &&
			result.data.action === (input.action ?? turnstileAction) &&
			result.data.cdata === input.nonce
		);
	} catch (error) {
		console.warn("Turnstile verification failed:", failureKind(error));
		return false;
	}
}
