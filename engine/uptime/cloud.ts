import {
	type Check,
	type ProbeConfig,
	ping,
	sample,
	samplePublic,
} from "./probes.ts";

type ShareCheck = { name: "share-health"; ok: boolean; reason: string };

async function shareHealth(fetcher: typeof fetch): Promise<ShareCheck> {
	const name = "share-health";
	const signal = AbortSignal.timeout(8_000);
	try {
		const response = await fetcher("https://share.doctorcre.com/", {
			method: "HEAD",
			redirect: "manual",
			signal,
		});
		if (response.status !== 404)
			return { name, ok: false, reason: `http_${response.status}` };
		// The share Worker answers its root with an uncached 404; a bare 404 is Cloudflare's, not ours.
		if (response.headers.get("cache-control") !== "no-store")
			return { name, ok: false, reason: "wrong_headers" };
		return { name, ok: true, reason: "ok" };
	} catch {
		return {
			name,
			ok: false,
			reason: signal.aborted ? "timeout" : "transport",
		};
	}
}

export async function runEdgeLiveness(
	env: Readonly<Record<string, string | undefined>>,
	fetcher: typeof fetch,
	time: number,
) {
	const config = {
		APP_ORIGIN: "https://app.doctorcre.com",
		APP_ENVIRONMENT: "production",
		ENGINE_ORIGIN: env.DOCTORCRE_LIVENESS_ENGINE_ORIGIN ?? "",
		ENGINE_JOBS_ORIGIN: env.DOCTORCRE_LIVENESS_ENGINE_JOBS_ORIGIN ?? "",
		ENGINE_ACCESS_CLIENT_ID: env.DOCTORCRE_LIVENESS_ACCESS_CLIENT_ID ?? "",
		ENGINE_ACCESS_CLIENT_SECRET:
			env.DOCTORCRE_LIVENESS_ACCESS_CLIENT_SECRET ?? "",
		UPTIME_HEALTHCHECKS_PING_URL:
			env.DOCTORCRE_LIVENESS_HEALTHCHECKS_PING_URL ?? "",
	} satisfies ProbeConfig;
	const accessParts = [
		config.ENGINE_JOBS_ORIGIN,
		config.ENGINE_ACCESS_CLIENT_ID,
		config.ENGINE_ACCESS_CLIENT_SECRET,
	];
	const jobsConfigured = accessParts.every(Boolean);
	const [workerChecks, share] = await Promise.all([
		jobsConfigured
			? sample(config, fetcher, time)
			: samplePublic(config, fetcher),
		shareHealth(fetcher),
	]);
	const checks: (Check | ShareCheck)[] = [...workerChecks, share];
	if (!jobsConfigured && accessParts.some(Boolean)) {
		checks.push({ name: "engine-jobs", ok: false, reason: "unconfigured" });
	}
	const down = checks.some(({ ok }) => ok === false);
	let delivery: "accepted" | "failed" | "skipped" = "skipped";
	if (config.UPTIME_HEALTHCHECKS_PING_URL) {
		try {
			await ping(config, fetcher, down, JSON.stringify(checks));
			delivery = "accepted";
		} catch {
			delivery = "failed";
		}
	}
	return { ok: !down && delivery !== "failed", checks, delivery };
}

if (import.meta.main) {
	const result = await runEdgeLiveness(process.env, fetch, Date.now());
	console.log(JSON.stringify(result));
	process.exitCode = result.ok ? 0 : 1;
}
