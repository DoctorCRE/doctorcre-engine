import { z } from "zod";
import {
	EMAIL_VERIFIER_PROVIDERS,
	type EmailCheckStatus,
	type EmailVerifierProvider,
} from "../../shared/lead-management-wire.ts";

export type EmailCheck = {
	email: string;
	status: Exclude<EmailCheckStatus, "unverified">;
	provider: EmailVerifierProvider;
	checked_at: string;
	mx_host: string | null;
	reason: string | null;
};

// A verifier answers null when it cannot decide, so a transient failure never overwrites a known status.
export interface EmailVerifier {
	verify(email: string): Promise<EmailCheck | null>;
}

export type ResolveMx = (
	domain: string,
) => Promise<{ exchange: string; priority: number }[]>;

const LOCAL_PART =
	/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const ROLE_LOCAL_PARTS = new Set([
	"info",
	"admin",
	"billing",
	"frontdesk",
	"office",
	"contact",
	"reception",
	"appointments",
	"scheduling",
	"hello",
	"noreply",
	"no-reply",
	"postmaster",
]);
const DISPOSABLE_DOMAINS = new Set([
	"mailinator.com",
	"guerrillamail.com",
	"10minutemail.com",
	"tempmail.com",
	"temp-mail.org",
	"yopmail.com",
	"trashmail.com",
	"sharklasers.com",
	"getnada.com",
	"dispostable.com",
	"maildrop.cc",
	"throwawaymail.com",
]);
const NO_ANSWER = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

function validSyntax(email: string) {
	const at = email.lastIndexOf("@");
	const local = email.slice(0, at);
	const labels = email.slice(at + 1).split(".");
	return (
		at > 0 &&
		email.length <= 254 &&
		local.length <= 64 &&
		LOCAL_PART.test(local) &&
		labels.length >= 2 &&
		labels.every((label) => DOMAIN_LABEL.test(label)) &&
		/^[a-z]{2,}$/.test(labels.at(-1) ?? "") &&
		z.email().safeParse(email).success
	);
}

export function isRoleAddress(email: string) {
	return ROLE_LOCAL_PARTS.has(email.split("@")[0] ?? "");
}

type Hygiene = Pick<EmailCheck, "status" | "reason">;

// Free checks that run before any paid or network lookup.
function hygiene(email: string): Hygiene | null {
	if (!validSyntax(email)) return { status: "invalid", reason: "syntax" };
	const [, domain = ""] = email.split("@");
	if (DISPOSABLE_DOMAINS.has(domain))
		return { status: "invalid", reason: "disposable_domain" };
	if (isRoleAddress(email))
		return { status: "role_address", reason: "role_address" };
	return null;
}

export class LocalMxVerifier implements EmailVerifier {
	readonly #resolveMx: ResolveMx;
	readonly #now: () => number;
	readonly #domains = new Map<string, Promise<string | null | undefined>>();

	constructor(resolveMx: ResolveMx, now: () => number = Date.now) {
		this.#resolveMx = resolveMx;
		this.#now = now;
	}

	// The best exchange, null when the domain takes no mail, undefined when DNS cannot say.
	#exchange(domain: string) {
		let lookup = this.#domains.get(domain);
		if (!lookup) {
			lookup = this.#resolveMx(domain).then(
				(records) => {
					const best = records
						.filter(({ exchange }) => exchange && exchange !== ".")
						.sort((a, b) => a.priority - b.priority)[0];
					return best ? best.exchange.toLowerCase() : null;
				},
				(error: unknown) =>
					error instanceof Error &&
					"code" in error &&
					NO_ANSWER.has(String(error.code))
						? null
						: undefined,
			);
			this.#domains.set(domain, lookup);
		}
		return lookup;
	}

	async verify(input: string): Promise<EmailCheck | null> {
		const email = input.trim().toLowerCase();
		const checked = {
			email,
			provider: "local-mx",
			mx_host: null,
		} satisfies Pick<EmailCheck, "email" | "provider" | "mx_host">;
		const checked_at = new Date(this.#now()).toISOString();
		const early = hygiene(email);
		if (early) return { ...checked, ...early, checked_at };
		const exchange = await this.#exchange(email.split("@")[1] ?? "");
		if (exchange === undefined) return null;
		return exchange === null
			? { ...checked, checked_at, status: "invalid", reason: "no_mx" }
			: {
					...checked,
					checked_at,
					status: "mx_ok",
					mx_host: exchange,
					reason: null,
				};
	}
}

const HTTP_VERIFY_PROVIDERS = EMAIL_VERIFIER_PROVIDERS.filter(
	(provider) => provider !== "local-mx",
);
export type HttpVerifyProvider = (typeof HTTP_VERIFY_PROVIDERS)[number];

type Verdict = Hygiene | null;

const PROVIDERS: Record<
	HttpVerifyProvider,
	{ url: (key: string, email: string) => URL; read: (body: unknown) => Verdict }
> = {
	millionverifier: {
		url: (key, email) =>
			new URL(
				`https://api.millionverifier.com/api/v3/?${new URLSearchParams({ api: key, email, timeout: "10" })}`,
			),
		read: (body) => {
			const { result, role } = Object(body);
			if (role === true)
				return { status: "role_address", reason: "role_address" };
			if (result === "ok") return { status: "verified", reason: null };
			if (result === "invalid" || result === "disposable")
				return { status: "invalid", reason: String(result) };
			return result === "catch_all"
				? { status: "mx_ok", reason: "catch_all" }
				: null;
		},
	},
	neverbounce: {
		url: (key, email) =>
			new URL(
				`https://api.neverbounce.com/v4/single/check?${new URLSearchParams({ key, email })}`,
			),
		read: (body) => {
			const { status, result, flags } = Object(body);
			if (status !== "success") return null;
			if (Array.isArray(flags) && flags.includes("role_account"))
				return { status: "role_address", reason: "role_address" };
			if (result === "valid") return { status: "verified", reason: null };
			if (result === "invalid" || result === "disposable")
				return { status: "invalid", reason: String(result) };
			return result === "catchall"
				? { status: "mx_ok", reason: "catch_all" }
				: null;
		},
	},
	zerobounce: {
		url: (key, email) =>
			new URL(
				`https://api.zerobounce.net/v2/validate?${new URLSearchParams({ api_key: key, email, ip_address: "" })}`,
			),
		read: (body) => {
			const { status, sub_status } = Object(body);
			if (sub_status === "role_based")
				return { status: "role_address", reason: "role_address" };
			if (status === "valid") return { status: "verified", reason: null };
			if (["invalid", "spamtrap", "abuse", "do_not_mail"].includes(status))
				return { status: "invalid", reason: String(sub_status || status) };
			return status === "catch-all"
				? { status: "mx_ok", reason: "catch_all" }
				: null;
		},
	},
};

export class HttpApiVerifier implements EmailVerifier {
	readonly #provider: HttpVerifyProvider;
	readonly #key: string;
	readonly #fetcher: typeof fetch;
	readonly #now: () => number;

	constructor(
		provider: HttpVerifyProvider,
		key: string,
		fetcher: typeof fetch,
		now: () => number = Date.now,
	) {
		this.#provider = provider;
		this.#key = key;
		this.#fetcher = fetcher;
		this.#now = now;
	}

	async #ask(email: string): Promise<Verdict> {
		const adapter = PROVIDERS[this.#provider];
		try {
			const response = await this.#fetcher(adapter.url(this.#key, email), {
				redirect: "error",
				signal: AbortSignal.timeout(30_000),
			});
			return response.ok ? adapter.read(await response.json()) : null;
		} catch (error) {
			console.error(
				"lead-radar email verify failed",
				this.#provider,
				error instanceof Error ? error.name : "error",
			);
			return null;
		}
	}

	async verify(input: string): Promise<EmailCheck | null> {
		const email = input.trim().toLowerCase();
		const verdict = hygiene(email) ?? (await this.#ask(email));
		return (
			verdict && {
				email,
				...verdict,
				provider: this.#provider,
				checked_at: new Date(this.#now()).toISOString(),
				mx_host: null,
			}
		);
	}
}

export function verifierFromEnv(
	env: Record<string, string | undefined>,
	{
		fetcher,
		resolveMx,
		now,
	}: { fetcher: typeof fetch; resolveMx: ResolveMx; now: () => number },
): EmailVerifier {
	const provider = env.EMAIL_VERIFY_PROVIDER?.trim().toLowerCase();
	const key = env.EMAIL_VERIFY_API_KEY?.trim();
	if (!provider && !key) return new LocalMxVerifier(resolveMx, now);
	const known = HTTP_VERIFY_PROVIDERS.find((name) => name === provider);
	if (!known || !key) throw new Error("email_verify_provider_invalid");
	return new HttpApiVerifier(known, key, fetcher, now);
}
