import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { get, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import { Parser } from "htmlparser2";
import robotsParser from "robots-parser";
import { getDomain } from "tldts";
import { z } from "zod";
import {
	type LeadRadarEnrich,
	NON_PRACTICE_DOMAINS,
} from "../../shared/lead-management.ts";
import { LEAD_RADAR_ENRICH_VERSION } from "../../shared/lead-management-wire.ts";
import type { LeadRadarClient } from "./engine-client.ts";
import { type EmailVerifier, isRoleAddress } from "./verify-email.ts";

const USER_AGENT = "DoctorCRELeadRadar";
const BODY_LIMIT = 512 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const CHALLENGE_STATUS = new Set([401, 403, 429, 503]);
const CHALLENGE_PAGE =
	/captcha|cf[-_]chl|cf-challenge|challenge-platform|checking your browser|verify (?:that )?you are human|just a moment|bot[ -](?:check|challenge|detection)|attention required|request (?:was )?blocked/i;

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const special = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] satisfies [string, number][])
	special.addSubnet(address, prefix);
for (const [address, prefix] of [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
] satisfies [string, number][])
	special.addSubnet(address, prefix, "ipv6");

function publicAddress(address: string, family: number) {
	if (address.includes("%") || isIP(address) !== family) return false;
	if (family === 4) return !special.check(address);
	return (
		family === 6 &&
		globalV6.check(address, "ipv6") &&
		!special.check(address, "ipv6")
	);
}

type RequestLookup = NonNullable<RequestOptions["lookup"]>;

export function publicLookup(
	resolve: (
		hostname: string,
		options: { all: true },
	) => Promise<LookupAddress[]> = lookup,
): RequestLookup {
	return (hostname, options, callback) => {
		void resolve(hostname, { all: true }).then(
			(addresses) => {
				if (
					!addresses.length ||
					addresses.some(
						({ address, family }) => !publicAddress(address, family),
					)
				)
					return callback(new Error("enrich_dns_refused"), "", 0);
				const selected = addresses.find(
					({ family }) => !options.family || family === options.family,
				);
				if (!selected) return callback(new Error("enrich_dns_refused"), "", 0);
				if (options.all) return callback(null, [selected]);
				callback(null, selected.address, selected.family);
			},
			() => callback(new Error("enrich_dns_refused"), "", 0),
		);
	};
}

type WebsiteResponse = {
	status: number;
	contentType?: string | undefined;
	location?: string | undefined;
	challenge?: boolean;
	body?: string;
};
type FetchPage = (
	url: URL,
	type: "text/plain" | "text/html",
) => Promise<WebsiteResponse>;

class Challenge extends Error {}
class Unavailable extends Error {}

const requestPage: FetchPage = (url, type) =>
	new Promise((resolve, reject) => {
		const request = get(
			url.href,
			{
				agent: false,
				lookup: publicLookup(),
				signal: AbortSignal.timeout(5000),
				headers: {
					"User-Agent": USER_AGENT,
					Accept: type,
					"Accept-Encoding": "identity",
				},
			},
			async (response) => {
				const status = response.statusCode ?? 0;
				const contentType = response.headers["content-type"]
					?.split(";")[0]
					?.trim()
					.toLowerCase();
				const result = {
					status,
					contentType,
					location: response.headers.location,
					challenge: response.headers["cf-mitigated"] === "challenge",
				};
				try {
					if (
						CHALLENGE_STATUS.has(status) ||
						result.challenge ||
						(contentType !== "text/html" && contentType !== type)
					) {
						response.destroy();
						resolve(result);
						return;
					}
					const encoding = response.headers["content-encoding"];
					if (encoding && encoding.toLowerCase() !== "identity")
						throw new Unavailable("enrich_encoding_refused");
					if (Number(response.headers["content-length"]) > BODY_LIMIT)
						throw new Unavailable("enrich_body_too_large");
					const parts: Buffer[] = [];
					let size = 0;
					for await (const part of response) {
						if (!Buffer.isBuffer(part))
							throw new Unavailable("enrich_invalid_chunk");
						size += part.byteLength;
						if (size > BODY_LIMIT)
							throw new Unavailable("enrich_body_too_large");
						parts.push(part);
					}
					resolve({
						...result,
						body: Buffer.concat(parts, size).toString("utf8"),
					});
				} catch (error) {
					response.destroy();
					reject(error);
				}
			},
		);
		request.on("error", reject);
	});

const registrableDomain = (hostname: string) =>
	getDomain(hostname, { allowPrivateDomains: true });

const excludedDomains = new Set<string>(NON_PRACTICE_DOMAINS);

export function practiceDomain(hostname: string) {
	const domain = registrableDomain(hostname);
	return domain && !excludedDomains.has(domain) ? domain : null;
}

function allowedUrl(url: URL | null, domain: string): url is URL {
	return (
		!!url &&
		url.protocol === "https:" &&
		!url.port &&
		!url.username &&
		!url.password &&
		registrableDomain(url.hostname) === domain
	);
}

async function follow(
	start: URL,
	domain: string,
	type: Parameters<FetchPage>[1],
	fetchPage: FetchPage,
	allowed: (url: URL) => Promise<boolean>,
) {
	let url = start;
	for (let redirects = 0; ; redirects++) {
		if (!(await allowed(url))) return null;
		const response = await fetchPage(url, type);
		if (
			response.challenge ||
			CHALLENGE_STATUS.has(response.status) ||
			(response.contentType === "text/html" &&
				CHALLENGE_PAGE.test(response.body ?? ""))
		)
			throw new Challenge("challenge");
		if (!REDIRECTS.has(response.status)) return { url, response };
		const target = response.location && URL.parse(response.location, url);
		if (redirects === 2 || !target || !allowedUrl(target, domain))
			throw new Unavailable("enrich_redirect_refused");
		url = target;
	}
}

function robotsRules(domain: string, fetchPage: FetchPage) {
	const rules = new Map<string, ReturnType<typeof robotsParser>>();
	return async (url: URL) => {
		let robot = rules.get(url.origin);
		if (!robot) {
			const address = new URL("/robots.txt", url);
			const page = await follow(
				address,
				domain,
				"text/plain",
				fetchPage,
				async () => true,
			);
			const response = page?.response;
			if (response?.status === 404 || response?.status === 410) {
				robot = robotsParser(address.href, "");
			} else if (
				response?.status === 200 &&
				response.contentType === "text/plain"
			) {
				robot = robotsParser(address.href, response.body ?? "");
			} else {
				throw new Unavailable("enrich_robots_unavailable");
			}
			rules.set(url.origin, robot);
		}
		return robot.isAllowed(url.href, USER_AGENT) === true;
	};
}

function firstEmail(html: string, domain: string) {
	let found: string | null = null;
	let text: string[] = [];
	let ignored = false;
	const consider = (value: string) => {
		for (const [match] of value.matchAll(
			/(?<![\w.!#$%&'*+/=?^{|}~`-])[\w.!#$%&'*+/=?^{|}~`-]{1,64}@[a-z0-9.-]+/gi,
		)) {
			const email = match.replace(/\.+$/, "").toLowerCase();
			const host = email.slice(email.lastIndexOf("@") + 1);
			if (
				registrableDomain(host) === domain &&
				!isRoleAddress(email) &&
				z.email().safeParse(email).success
			)
				return email;
		}
		return null;
	};
	const flush = () => {
		found ??= consider(text.join(""));
		text = [];
	};
	const ignoredTag = (name: string) => name === "script" || name === "style";
	new Parser({
		onopentag(name, attributes) {
			flush();
			if (ignoredTag(name)) ignored = true;
			const href = attributes.href;
			if (name === "a" && href?.toLowerCase().startsWith("mailto:")) {
				try {
					found ??= consider(
						decodeURIComponent(href.slice(7).split("?")[0] ?? ""),
					);
				} catch (error) {
					if (!(error instanceof URIError)) throw error;
				}
			}
		},
		ontext(value) {
			if (!ignored && !found) text.push(value);
		},
		onclosetag(name) {
			flush();
			if (ignoredTag(name)) ignored = false;
		},
		onend: flush,
	}).end(html);
	return found;
}

async function findContact(url: URL, domain: string, fetchPage: FetchPage) {
	const allowed = robotsRules(domain, fetchPage);
	let found: { email: string; url: string } | null = null;
	for (const path of ["/", "/contact"]) {
		const page = await follow(
			new URL(path, url),
			domain,
			"text/html",
			fetchPage,
			allowed,
		);
		if (
			found ||
			!page ||
			page.response.status !== 200 ||
			page.response.contentType !== "text/html"
		)
			continue;
		const email = firstEmail(page.response.body ?? "", domain);
		if (email) found = { email, url: page.url.href };
	}
	return found;
}

function contactWebsite(
	website: string | null,
	emailDomains: readonly string[],
	worked: boolean,
) {
	const addresses = new Set(
		emailDomains.filter(
			(host) => /^[a-z0-9.-]+$/.test(host) && practiceDomain(host),
		),
	);
	const [host] = addresses;
	for (const address of [
		website,
		addresses.size === 1 && host ? `https://${host}` : null,
	]) {
		if (!address) continue;
		const url = URL.parse(address);
		if (!url) continue;
		const domain = practiceDomain(url.hostname);
		const upgrade = worked && url.protocol === "http:" && !url.port;
		if (upgrade) url.protocol = "https:";
		if (domain && allowedUrl(url, domain))
			return { url, domain, address: upgrade ? url.href : address };
	}
	return null;
}

async function checkedContact(
	url: URL,
	domain: string,
	fetchPage: FetchPage,
	verifier: EmailVerifier,
) {
	const found = await findContact(url, domain, fetchPage);
	const check = found ? await verifier.verify(found.email) : null;
	if (found && !check) throw new Unavailable("enrich_check_unavailable");
	return {
		found_on_url: found?.url ?? null,
		email: check?.email ?? null,
		check,
	};
}

export async function runEnrichContacts({
	engine,
	verifier,
	fetchPage = requestPage,
}: {
	engine: Pick<LeadRadarClient, "pendingContacts" | "enrich">;
	verifier: EmailVerifier;
	fetchPage?: FetchPage;
}) {
	const items: LeadRadarEnrich["items"] = [];
	let checked = 0;
	const skipped: {
		candidate_id: string | null;
		party_id?: string;
		reason: "challenge" | "unavailable";
	}[] = [];
	for (const candidate of await engine.pendingContacts()) {
		const worked = "party_id" in candidate;
		const target = worked
			? { party_id: candidate.party_id, candidate_id: candidate.candidate_id }
			: { candidate_id: candidate.id };
		const site = contactWebsite(
			candidate.website_url,
			worked ? candidate.email_domains : [],
			worked,
		);
		if (!site) {
			skipped.push({ ...target, reason: "unavailable" });
			continue;
		}
		const base = { ...target, website_url: site.address };
		try {
			const contact = await checkedContact(
				site.url,
				site.domain,
				fetchPage,
				verifier,
			);
			items.push({ ...base, ...contact });
			checked++;
		} catch (error) {
			const challenge = error instanceof Challenge;
			skipped.push({
				...target,
				reason: challenge ? "challenge" : "unavailable",
			});
			// The existing contact_enriched signal keeps challenged sites out of the next pending runs.
			if (challenge)
				items.push({
					...base,
					found_on_url: null,
					email: null,
					check: null,
				});
		}
	}
	const receipt = items.length
		? await engine.enrich({ schema_version: LEAD_RADAR_ENRICH_VERSION, items })
		: null;
	return { checked, skipped, receipt };
}
