import { z } from "zod";
import {
	emailCheckStatusSchema,
	type LeadRadarEnrich,
	type LeadRadarIngest,
	leadDailyOutreachSchema,
	leadRadarEnrichSchema,
	leadRadarIngestSchema,
	pendingContactEnrichmentSchema,
} from "../../shared/lead-management.ts";
import type { EmailCheck } from "./verify-email.ts";

const access = z.object({
	ENGINE_ORIGIN: z.url({ protocol: /^https$/ }),
	ENGINE_ACCESS_CLIENT_ID: z.string().min(1),
	ENGINE_ACCESS_CLIENT_SECRET: z.string().min(1),
});

const candidateAddress = z
	.string()
	.trim()
	.min(1)
	.max(320)
	.refine((value) => !/[\s\0]/.test(value));
const receipt = z.record(z.string(), z.json());
const pending = z.strictObject({ emails: z.array(candidateAddress) });
const sources = z.object({
	sources: z.array(
		z.object({
			id: z.string(),
			last_ok_at: z.iso.datetime({ offset: true }).nullable(),
		}),
	),
});
const emailChecks = z.strictObject({
	checks: z.array(
		z
			.strictObject({
				email: candidateAddress,
				status: emailCheckStatusSchema.exclude(["unverified"]),
				provider: z.string().min(1),
				checked_at: z.iso.datetime({ offset: true }),
				mx_host: z.string().nullable(),
				reason: z.string().nullable(),
			})
			.refine(
				({ email, status }) =>
					status === "invalid" || z.email().safeParse(email).success,
			),
	),
});

const RETRY_DELAYS = [300_000, 300_000, 300_000];

class TransientFailure extends Error {}

const transient = (status: number) =>
	status === 408 || status === 429 || status >= 500;

type Env = Record<string, string | undefined>;
type Sleep = (ms: number) => Promise<void>;

function jobRequests(
	env: Env,
	fetcher: typeof fetch,
	sleep: Sleep,
	job: Record<string, string>,
) {
	const config = access.parse(env);
	const headers = {
		"CF-Access-Client-Id": config.ENGINE_ACCESS_CLIENT_ID,
		"CF-Access-Client-Secret": config.ENGINE_ACCESS_CLIENT_SECRET,
		...job,
	};

	async function once(url: URL, init: RequestInit) {
		const response = await fetcher(url, init).catch((error: unknown) => {
			throw new TransientFailure(String(error));
		});
		if (response.ok) return JSON.parse(await response.text()) as unknown;
		await response.body?.cancel();
		const failure = `${url.pathname} returned ${response.status}`;
		throw transient(response.status)
			? new TransientFailure(failure)
			: new Error(failure);
	}

	// Posts are idempotent (run_key, email, Central day), so a transient failure resends the same body.
	return async function request(path: string, body?: unknown, retry = true) {
		const url = new URL(`/jobs/${path}`, config.ENGINE_ORIGIN);
		const init: RequestInit =
			body === undefined
				? { headers, redirect: "manual" }
				: {
						method: "POST",
						body: JSON.stringify(body),
						headers: { ...headers, "Content-Type": "application/json" },
						redirect: "manual",
					};
		for (const delay of body === undefined || !retry ? [] : RETRY_DELAYS) {
			try {
				return await once(url, init);
			} catch (error) {
				if (!(error instanceof TransientFailure)) throw error;
				await sleep(delay);
			}
		}
		return once(url, init);
	};
}

export function leadRadarClient(env: Env, fetcher: typeof fetch, sleep: Sleep) {
	const radar = jobRequests(env, fetcher, sleep, {
		"Engine-Job": "lead_radar",
	});
	const request = (path: string, body?: unknown, retry = true) =>
		radar(`lead-radar/${path}`, body, retry);
	return {
		lastOkAt: async (sourceId: string) =>
			sources
				.parse(await request("sources"))
				.sources.find(({ id }) => id === sourceId)?.last_ok_at ?? null,
		pendingContacts: async () => {
			const { candidates, worked_leads } = pendingContactEnrichmentSchema.parse(
				await request("enrich/pending?limit=50"),
			);
			return [...candidates, ...worked_leads];
		},
		enrich: async (batch: LeadRadarEnrich) =>
			receipt.parse(
				await request("enrich", leadRadarEnrichSchema.parse(batch), false),
			),
		ingest: async (batch: LeadRadarIngest) =>
			receipt.parse(
				await request("ingest", leadRadarIngestSchema.parse(batch)),
			),
		pendingEmails: async (limit: number) =>
			pending.parse(await request(`email-checks/pending?limit=${limit}`))
				.emails,
		enrolledEmails: async () =>
			pending.parse(await request("email-checks/pending?upgrade=enrolled"))
				.emails,
		recordEmailChecks: async (checks: EmailCheck[]) =>
			receipt.parse(
				await request("email-checks", emailChecks.parse({ checks })),
			),
	};
}

export type LeadRadarClient = ReturnType<typeof leadRadarClient>;

export async function prepareDailyBatch(
	env: Env,
	fetcher: typeof fetch,
	sleep: Sleep,
	partner: string,
) {
	const request = jobRequests(env, fetcher, sleep, {
		"Engine-Job": "lead_outreach",
		"Engine-For-User": partner,
	});
	return leadDailyOutreachSchema.parse(
		await request("lead-outreach/daily-batch", {}),
	);
}
