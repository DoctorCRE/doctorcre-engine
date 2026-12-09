import { z } from "zod";

export const centralDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

const access = z.object({
	ENGINE_ORIGIN: z.url({ protocol: /^https$/ }),
	ENGINE_ACCESS_CLIENT_ID: z.string().min(1),
	ENGINE_ACCESS_CLIENT_SECRET: z.string().min(1),
});

function accessFetch(
	env: Record<string, string | undefined>,
	send: typeof fetch,
) {
	const config = access.parse(env);
	return async (path: `/intake/${string}`, request?: RequestInit) => {
		const headers = new Headers(request?.headers);
		headers.set("CF-Access-Client-Id", config.ENGINE_ACCESS_CLIENT_ID);
		headers.set("CF-Access-Client-Secret", config.ENGINE_ACCESS_CLIENT_SECRET);
		const response = await send(new URL(path, config.ENGINE_ORIGIN), {
			...request,
			headers,
			redirect: "error",
		});
		if (!response.ok) {
			const refusal = z.object({ error: z.string().regex(/^[a-z_]+$/) });
			const body = refusal.safeParse(await response.json().catch(() => null));
			throw new Error(
				`${path.split("?")[0]} returned ${response.status}${body.success ? ` ${body.data.error}` : ""}`,
			);
		}
		return response;
	};
}

export function intakeClient(
	env: Record<string, string | undefined>,
	send = fetch,
) {
	const call = accessFetch(env, send);
	return async <T>(
		path: `/intake/${string}`,
		schema: z.ZodType<T>,
		request?: RequestInit,
	): Promise<T> => schema.parse(await (await call(path, request)).json());
}

export function intakeMediaReader(
	env: Record<string, string | undefined>,
	send = fetch,
) {
	const call = accessFetch(env, send);
	return async (documentId: string) => {
		const response = await call(
			`/intake/media/${encodeURIComponent(documentId)}`,
		);
		return {
			bytes: new Uint8Array(await response.arrayBuffer()),
			contentType: response.headers.get("Content-Type") ?? "",
		};
	};
}

export type Intake = ReturnType<typeof intakeClient>;

export function jsonPost(body: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	};
}
