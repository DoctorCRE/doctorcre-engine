import { z } from "zod";

export const turnstileAction = "portal_magic_link";

const proof = z.object({
	success: z.literal(true),
	hostname: z.string(),
	action: z.literal(turnstileAction),
	cdata: z.string(),
});

export async function verifyTurnstile(
	input: {
		secret: string;
		token: string;
		ip: string;
		hostname: string;
		nonce: string;
	},
	send = fetch,
): Promise<boolean> {
	try {
		const response = await send(
			"https://challenges.cloudflare.com/turnstile/v0/siteverify",
			{
				method: "POST",
				body: new URLSearchParams({
					secret: input.secret,
					response: input.token,
					remoteip: input.ip,
					idempotency_key: crypto.randomUUID(),
				}),
			},
		);
		if (!response.ok) return false;
		const result = proof.safeParse(await response.json());
		return (
			result.success &&
			result.data.hostname === input.hostname &&
			result.data.cdata === input.nonce
		);
	} catch {
		return false;
	}
}
