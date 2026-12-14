import { timingSafeEqual } from "node:crypto";

type Partner = { slug: string; display: string };
export type SessionEnv = {
	Variables: { partner: Partner };
};

// The old system's bodies: its browser sign-in refusal, and its Worker's
// answer when its session store threw.
export const sessionRefusals = {
	401: () => ({ error: "unauthorized", state: "sign_in_required" }),
	403: () => ({ error: "forbidden" }),
	503: () => ({ error: "internal_error", correlation_id: crypto.randomUUID() }),
};

export async function equalTokens(
	expected: string,
	received: string,
): Promise<boolean> {
	const encoder = new TextEncoder();
	const [left, right] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(expected)),
		crypto.subtle.digest("SHA-256", encoder.encode(received)),
	]);
	return timingSafeEqual(new Uint8Array(left), new Uint8Array(right));
}

export async function hasWriteProof(
	request: Request,
	origin: string,
	csrfToken: string,
): Promise<boolean> {
	if (request.method === "GET" || request.method === "HEAD") return true;
	const token = request.headers.get("x-carr-csrf");
	return (
		request.headers.get("Origin") === origin &&
		request.headers.get("Sec-Fetch-Site") === "same-origin" &&
		Boolean(token && (await equalTokens(csrfToken, token)))
	);
}
