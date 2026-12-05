import { z } from "zod";
import { failureKind } from "../../failure.ts";

type Platform = "linkedin" | "facebook" | "instagram" | "x";
export type PostFormat = "text" | "photo" | "photo_set" | "document" | "video";

type Refusal = {
	kind: "refused";
	reason: `${Platform}_refused_${number}` | "media_refused";
};
type Failure = Refusal | { kind: "unconfirmed" };
type Outcome<T> = T | Failure;

type PlatformPost<Format extends PostFormat> = {
	platform_account_id: string;
	token: string;
	format: Format;
	text: string;
	x_reply_to: string | null;
};

export type ByteMedia = {
	content_type: string;
	bytes: Uint8Array<ArrayBuffer>;
};

export type MediaRange = { offset: number; length: number };

export type StreamMedia = {
	content_type: string;
	getSize(): Promise<number>;
	open(range?: MediaRange): Promise<Pick<R2ObjectBody, "body" | "size">>;
};

export type UrlMedia = {
	content_type: string;
	url: string;
};

export type PreparePost<
	Media,
	Format extends PostFormat,
> = PlatformPost<Format> & { media: readonly Media[] };

type PreparedPost<Format extends PostFormat> = PlatformPost<Format> & {
	media_ids: readonly string[];
};

export type PlatformAdapter<Media, Format extends PostFormat> = {
	prepare(
		post: PreparePost<Media, Format>,
		fetcher: typeof fetch,
	): Promise<Outcome<{ kind: "prepared"; ids: string[] }>>;
	mediaReady?(
		post: PreparedPost<Format>,
		fetcher: typeof fetch,
	): Promise<Outcome<{ kind: "ready" } | { kind: "waiting" }>>;
	send(
		post: PreparedPost<Format>,
		fetcher: typeof fetch,
	): Promise<Outcome<{ kind: "published"; platform_post_id: string }>>;
};

class PlatformFailure extends Error {
	readonly outcome: Failure;

	constructor(outcome: Failure) {
		super(outcome.kind === "refused" ? outcome.reason : outcome.kind);
		this.outcome = outcome;
	}
}

export async function attempt<T>(
	publish: () => Promise<T>,
): Promise<Outcome<T>> {
	try {
		return await publish();
	} catch (error) {
		if (error instanceof PlatformFailure) return error.outcome;
		throw error;
	}
}

export function requireValue<T>(value: T | null | undefined): T {
	if (value == null) throw new PlatformFailure({ kind: "unconfirmed" });
	return value;
}

export const providerId = z.string().trim().min(1);

export async function readJson<T>(
	response: Response,
	schema: z.ZodType<T>,
): Promise<T> {
	const body: unknown = await response.json().catch(() => undefined);
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw new PlatformFailure({ kind: "unconfirmed" });
	return parsed.data;
}

export function bearer(token: string) {
	return { Authorization: `Bearer ${token}` };
}

export function jsonPost(body: object, headers: Record<string, string>) {
	return {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify(body),
	};
}

export async function platformRequest(
	platform: Platform,
	fetcher: typeof fetch,
	url: string,
	init: RequestInit,
): Promise<Response> {
	const response = await fetcher(url, {
		...init,
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	}).catch(() => {
		throw new PlatformFailure({ kind: "unconfirmed" });
	});
	if (response.ok) return response;
	await response.body?.cancel().catch((error: unknown) => {
		console.warn("Social platform response cleanup failed", {
			platform,
			error: failureKind(error),
		});
	});
	if (response.status >= 400 && response.status < 500) {
		throw new PlatformFailure({
			kind: "refused",
			reason: `${platform}_refused_${response.status}`,
		});
	}
	throw new PlatformFailure({ kind: "unconfirmed" });
}
