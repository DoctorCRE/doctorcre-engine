import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ZodError } from "zod";
import type {
	RadarAdapter,
	RadarCategory,
	RadarCorridor,
	RadarIngestBatch,
	RadarSource,
	RadarStage,
} from "../../shared/territory-radar.ts";

export type SourceFor<Adapter extends RadarAdapter> = Extract<
	RadarSource,
	{ adapter: Adapter }
>;

export type RadarSignal = {
	external_id: string;
	title: string;
	source_url: string;
	published_at?: string;
	summary?: string;
	location_text?: string;
	corridor?: RadarCorridor;
	jurisdiction?: string;
	city?: string;
	county?: string;
	zip?: string;
	parcel_id?: string;
	category?: RadarCategory;
	stage?: RadarStage;
	pdf?: true;
	agenda?: Pick<RadarSignal, "external_id" | "source_url">;
	tenant?: string;
};

type SourceHealth = RadarIngestBatch["sources"][number];
export type FailureKind = Exclude<
	NonNullable<SourceHealth["error_kind"]>,
	"truncated"
>;

export type RadarValidators = {
	etag?: string;
	lastModified?: string;
};

type SourceRead =
	| {
			status: "ok";
			error_kind: "truncated" | null;
			signals: RadarSignal[];
			validators?: RadarValidators;
	  }
	| { status: "failed"; error_kind: FailureKind; signals: RadarSignal[] }
	| { status: "skipped"; error_kind: null; signals: [] };

type RadarResponse<T> =
	| { kind: "ok"; body: T; url: URL; validators: RadarValidators }
	| { kind: "not_modified" }
	| { kind: "failed"; error_kind: FailureKind };

type RequestOptions = {
	headers?: Headers | Record<string, string>;
	timeoutMs?: number;
	httpOnly?: boolean;
};

export class SourceShapeError extends Error {}

export function failureKindOf(error: unknown): FailureKind | null {
	if (
		error instanceof SourceShapeError ||
		error instanceof SyntaxError ||
		error instanceof ZodError
	) {
		return "shape_changed";
	}
	if (error instanceof RadarRequestError) return error.kind;
	return null;
}

export async function readSource(
	read: () => Promise<SourceRead>,
): Promise<SourceRead> {
	try {
		return await read();
	} catch (error) {
		const kind = failureKindOf(error);
		if (kind !== null)
			return { status: "failed", error_kind: kind, signals: [] };
		throw error;
	}
}

class RadarRequestError extends Error {
	readonly kind: FailureKind;

	constructor(kind: FailureKind) {
		super(kind);
		this.kind = kind;
	}
}

function validatorsFrom(headers: Headers): RadarValidators {
	const validators: RadarValidators = {};
	const etag = headers.get("etag");
	const lastModified = headers.get("last-modified");
	if (etag) validators.etag = etag;
	if (lastModified) validators.lastModified = lastModified;
	return validators;
}

function isChallenge(text: string): boolean {
	if (
		!/^\s*(?:<!doctype\s+html\b|<html\b|<head\b|<title\b|<body\b|<form\b)/i.test(
			text,
		)
	)
		return false;
	return /<title\b[^>]*>\s*(?:just a moment|attention required|access denied|verify (?:that )?you are human|captcha|sign in|log in)\b|id\s*=\s*["']challenge-form["']|\/cdn-cgi\/challenge-platform\/(?!(?:[^"'\s<>]*\/)?precursor\/main\.js\b)/i.test(
		text,
	);
}

function isLogin(url: URL): boolean {
	return /\/(?:login|log-in|signin|sign-in|captcha|paywall)(?:[/.]|$)/i.test(
		url.pathname,
	);
}

function redirectTo(response: Response, url: URL) {
	const location = response.headers.get("location");
	return location && [301, 302, 303, 307, 308].includes(response.status)
		? URL.parse(location, url)
		: null;
}

function blocksHost(response: Response, redirect: URL | null) {
	return (
		[401, 402, 403].includes(response.status) ||
		response.headers.get("cf-mitigated") === "challenge" ||
		(redirect && isLogin(redirect))
	);
}

function responsePage(body: unknown) {
	if (typeof body === "string") return body;
	return body instanceof Uint8Array
		? new TextDecoder().decode(body.subarray(0, 8192))
		: "";
}

async function pdfBytes(
	response: Response,
	remaining: number,
): Promise<Uint8Array | null> {
	if (Number(response.headers.get("content-length")) > remaining) {
		await response.body?.cancel();
		return null;
	}
	const reader = response.body?.getReader();
	if (!reader) return null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > remaining) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, size);
}

type Host = {
	startedAt?: number;
	pending: Promise<void>;
	blocked: boolean;
};

type RequestOutcome<T> =
	| RadarResponse<T>
	| { kind: "redirect"; url: URL }
	| { kind: "retry" };

const reservedIpv4: readonly (readonly [string, number])[] = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
];

function ipv4Number(address: string): number {
	return address
		.split(".")
		.reduce((total, octet) => total * 256 + Number(octet), 0);
}

function isPublicIpv4(value: number): boolean {
	return !reservedIpv4.some(
		([base, bits]) =>
			Math.floor(value / 2 ** (32 - bits)) ===
			Math.floor(ipv4Number(base) / 2 ** (32 - bits)),
	);
}

function ipv6Groups(address: string): number[] | null {
	if (address.includes("%")) return null;
	const dotted = /\d+\.\d+\.\d+\.\d+$/.exec(address)?.[0];
	let text = address;
	if (dotted) {
		if (isIP(dotted) !== 4) return null;
		const value = ipv4Number(dotted);
		text = `${address.slice(0, -dotted.length)}${Math.floor(value / 65536).toString(16)}:${(value % 65536).toString(16)}`;
	}
	const [head = "", tail, extra] = text.split("::");
	if (extra !== undefined) return null;
	const left = head ? head.split(":") : [];
	const right = tail ? tail.split(":") : [];
	const gap = tail === undefined ? 0 : 8 - left.length - right.length;
	const groups = [...left, ...Array(Math.max(gap, 0)).fill("0"), ...right].map(
		(group) => Number.parseInt(group, 16),
	);
	return groups.length === 8 && groups.every((group) => group >= 0)
		? groups
		: null;
}

export function isPublicIp(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return isPublicIpv4(ipv4Number(address));
	const groups = family === 6 ? ipv6Groups(address) : null;
	if (!groups) return false;
	const [first = 0, second = 0, third = 0] = groups;
	const embedded = (high = 0, low = 0) => isPublicIpv4(high * 65536 + low);
	if (groups.slice(0, 5).every((group) => group === 0)) {
		const marker = groups[5];
		if (marker === 0 || marker === 0xffff)
			return embedded(groups[6], groups[7]);
	}
	if (
		first === 0x64 &&
		second === 0xff9b &&
		groups.slice(2, 6).every((group) => group === 0)
	)
		return embedded(groups[6], groups[7]);
	if (first === 0x2002) return embedded(second, third);
	return (
		(first & 0xe000) === 0x2000 &&
		!(first === 0x2001 && (second < 0x200 || second === 0xdb8)) &&
		!(first === 0x3fff && second < 0x1000)
	);
}

function isLocalName(hostname: string): boolean {
	return (
		hostname === "localhost" || /\.(?:localhost|local|internal)$/.test(hostname)
	);
}

export type RadarLookup = (
	hostname: string,
	options: { all: true; verbatim: true },
) => Promise<{ address: string }[]>;

export function createRadarHttp({
	fetcher = globalThis.fetch,
	now = Date.now,
	sleep = (ms: number) =>
		new Promise<void>((resolve) => setTimeout(resolve, ms)),
	lookup = dnsLookup,
}: {
	fetcher?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	lookup?: RadarLookup | undefined;
} = {}) {
	const hosts = new Map<string, Host>();

	async function checkPublicDestination(
		url: URL,
	): Promise<{ allowed: true } | { allowed: false; error_kind: FailureKind }> {
		const hostname = url.hostname
			.replace(/^\[|\]$/g, "")
			.toLowerCase()
			.replace(/\.$/, "");
		const rejected = { allowed: false, error_kind: "http_error" } as const;
		if (isLocalName(hostname)) return rejected;
		if (isIP(hostname))
			return isPublicIp(hostname) ? { allowed: true } : rejected;
		const addresses = await lookup(hostname, {
			all: true,
			verbatim: true,
		}).then(
			(found) => found,
			() => [],
		);
		return addresses.length > 0 &&
			addresses.every(({ address }) => isPublicIp(address))
			? { allowed: true }
			: rejected;
	}

	async function send<T>({
		url,
		options,
		headers,
		host,
		throttled,
		read,
	}: {
		url: URL;
		options: RequestOptions;
		headers: Headers;
		host: Host;
		throttled: boolean;
		read: (response: Response) => Promise<T>;
	}): Promise<RequestOutcome<T>> {
		if (host.blocked) return { kind: "failed", error_kind: "blocked" };
		if (host.startedAt !== undefined) {
			const delay = host.startedAt + 1000 - now();
			if (delay > 0) await sleep(delay);
		}
		host.startedAt = now();
		const deadline = AbortSignal.timeout(options.timeoutMs ?? 30_000);
		try {
			const response = await fetcher(url, {
				headers,
				redirect: "manual",
				signal: deadline,
			});
			const redirect = redirectTo(response, url);
			if (blocksHost(response, redirect)) {
				host.blocked = true;
				await response.body?.cancel();
				return { kind: "failed", error_kind: "blocked" };
			}
			if (response.status === 429 && !throttled) {
				await response.body?.cancel();
				await sleep(30_000);
				return { kind: "retry" };
			}
			if (response.status === 304) return { kind: "not_modified" };
			if (!response.ok) {
				await response.body?.cancel();
				return redirect
					? { kind: "redirect", url: redirect }
					: { kind: "failed", error_kind: "http_error" };
			}
			const body = await read(response);
			if (isChallenge(responsePage(body))) {
				host.blocked = true;
				return { kind: "failed", error_kind: "blocked" };
			}
			return {
				kind: "ok",
				body,
				url,
				validators: validatorsFrom(response.headers),
			};
		} catch {
			return {
				kind: "failed",
				error_kind: host.blocked
					? "blocked"
					: deadline.aborted
						? "timeout"
						: "http_error",
			};
		}
	}

	async function get<T>(
		address: string | URL,
		options: RequestOptions,
		read: (response: Response) => Promise<T>,
	): Promise<RadarResponse<T>> {
		const headers = new Headers(options.headers);
		headers.set("user-agent", "DoctorCRE Territory Radar collector");
		let url = new URL(address);
		let throttled = false;
		let redirects = 0;
		for (;;) {
			if (
				!(
					url.protocol === "http:" ||
					(url.protocol === "https:" && !options.httpOnly)
				) ||
				url.username ||
				url.password
			) {
				return { kind: "failed", error_kind: "http_error" };
			}
			const destination = await checkPublicDestination(url);
			if (!destination.allowed)
				return { kind: "failed", error_kind: destination.error_kind };
			const host = hosts.get(url.hostname) ?? {
				pending: Promise.resolve(),
				blocked: false,
			};
			hosts.set(url.hostname, host);
			const input = { url, options, headers, host, throttled, read };
			const next = host.pending.then(() => send(input));
			host.pending = next.then(
				() => undefined,
				() => undefined,
			);

			const response = await next;
			if (response.kind === "retry") {
				throttled = true;
				continue;
			}
			if (response.kind === "redirect") {
				if (++redirects > 20)
					return { kind: "failed", error_kind: "http_error" };
				url = response.url;
				continue;
			}
			return response;
		}
	}

	return {
		async text(address: string | URL, options: RequestOptions = {}) {
			const response = await get(address, options, (r) => r.text());
			if (response.kind === "failed")
				throw new RadarRequestError(response.error_kind);
			return response;
		},
		async pdf(
			address: string,
			remaining: number,
			options: RequestOptions = {},
		) {
			const response = await get(address, options, (r) =>
				pdfBytes(r, remaining),
			);
			if (response.kind === "failed")
				throw new RadarRequestError(response.error_kind);
			return response.kind === "ok" ? response.body : null;
		},
	};
}

export type RadarHttp = ReturnType<typeof createRadarHttp>;

export async function fetchRadarJson(
	address: string | URL,
	http: RadarHttp,
	timeoutMs?: number,
): Promise<unknown> {
	const response = await http.text(address, {
		headers: { accept: "application/json" },
		...(timeoutMs === undefined ? {} : { timeoutMs }),
	});
	if (response.kind !== "ok") throw new SourceShapeError();
	return JSON.parse(response.body);
}

export function utcTimestamp(value: string | number): string | undefined {
	const date = new Date(value);
	return Number.isNaN(date.getTime())
		? undefined
		: date.toISOString().replace(/\.000Z$/, "Z");
}
