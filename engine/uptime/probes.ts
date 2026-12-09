export type ProbeConfig = {
	APP_ORIGIN: string;
	APP_ENVIRONMENT: string;
	ENGINE_ORIGIN: string;
	ENGINE_JOBS_ORIGIN?: string;
	ENGINE_ACCESS_CLIENT_ID?: string;
	ENGINE_ACCESS_CLIENT_SECRET?: string;
	UPTIME_HEALTHCHECKS_PING_URL?: string;
};

type ProbeName = "app-release" | "engine-health" | "engine-jobs";
export type Check = {
	name: ProbeName;
	ok: boolean | null;
	reason: string;
};

const chicagoTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	hour: "numeric",
	minute: "numeric",
	hourCycle: "h23",
});

const cadencePath = "/jobs/cadence?collection=next_steps&status=open&limit=1";
const pingPattern =
	/^https:\/\/hc-ping\.com\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): value is string =>
	typeof value === "string" && value.trim().length > 0;

function appRelease(value: unknown, environment: string) {
	if (!record(value)) return false;
	const route = value.route_contract;
	return (
		value.service === "doctorcre-app" &&
		value.environment === environment &&
		typeof value.source_commit === "string" &&
		/^[a-f0-9]{40}$/.test(value.source_commit) &&
		text(value.provider_version_id) &&
		record(route) &&
		route.schema === "doctorcre-app-routes.v1" &&
		typeof route.version === "string" &&
		/^\d+\.\d+\.\d+$/.test(route.version)
	);
}

function engineHealth(value: unknown) {
	return record(value) && value.ok === true && text(value.version);
}

function cadencePage(value: unknown) {
	return (
		record(value) &&
		Array.isArray(value.items) &&
		value.items.length <= 1 &&
		(value.next_cursor === null || text(value.next_cursor))
	);
}

function endpoint(origin: string | undefined, path: string) {
	const url = URL.parse(origin ?? "");
	return url?.protocol === "https:" && url.origin === origin
		? new URL(path, url)
		: null;
}

async function check(
	name: ProbeName,
	url: URL | null,
	fetcher: typeof fetch,
	validate: (value: unknown) => boolean,
	headers: HeadersInit = {},
): Promise<Check> {
	if (!url) return { name, ok: false, reason: "unconfigured" };
	const signal = AbortSignal.timeout(8_000);
	try {
		const response = await fetcher(url, {
			redirect: "manual",
			signal,
			headers,
		});
		if (!response.ok)
			return { name, ok: false, reason: `http_${response.status}` };
		const value: unknown = await response.json();
		const ok = validate(value);
		return { name, ok, reason: ok ? "ok" : "wrong_shape" };
	} catch {
		return {
			name,
			ok: false,
			reason: signal.aborted ? "timeout" : "invalid_json_or_transport",
		};
	}
}

function jobsHeaders(config: ProbeConfig) {
	if (
		!text(config.ENGINE_ACCESS_CLIENT_ID) ||
		!text(config.ENGINE_ACCESS_CLIENT_SECRET)
	)
		return null;
	return {
		"CF-Access-Client-Id": config.ENGINE_ACCESS_CLIENT_ID,
		"CF-Access-Client-Secret": config.ENGINE_ACCESS_CLIENT_SECRET,
		"Engine-Job": "cadence",
	};
}

export function samplePublic(
	config: ProbeConfig,
	fetcher: typeof fetch,
): Promise<Check[]> {
	return Promise.all([
		check(
			"app-release",
			endpoint(config.APP_ORIGIN, "/app-release"),
			fetcher,
			(value) => appRelease(value, config.APP_ENVIRONMENT),
		),
		check(
			"engine-health",
			endpoint(config.ENGINE_ORIGIN, "/health"),
			fetcher,
			engineHealth,
		),
	]);
}

export async function sample(
	config: ProbeConfig,
	fetcher: typeof fetch,
	scheduledTime: number,
	recheckJobs = true,
): Promise<Check[]> {
	const parts = chicagoTime.formatToParts(scheduledTime);
	const hour = Number(parts.find(({ type }) => type === "hour")?.value);
	const minute = Number(parts.find(({ type }) => type === "minute")?.value);
	const reason =
		hour >= 1 && hour < 6
			? "skipped_quiet_window"
			: minute % 15 !== 0 && !recheckJobs
				? "skipped_cadence_interval"
				: null;
	const headers = jobsHeaders(config);
	const jobs: Check | Promise<Check> = reason
		? { name: "engine-jobs", ok: null, reason }
		: check(
				"engine-jobs",
				headers ? endpoint(config.ENGINE_JOBS_ORIGIN, cadencePath) : null,
				fetcher,
				cadencePage,
				headers ?? undefined,
			);
	const [publicChecks, jobsCheck] = await Promise.all([
		samplePublic(config, fetcher),
		jobs,
	]);
	return [...publicChecks, jobsCheck];
}

export function configured(config: ProbeConfig) {
	return Boolean(
		config.APP_ENVIRONMENT &&
			endpoint(config.APP_ORIGIN, "/app-release") &&
			endpoint(config.ENGINE_ORIGIN, "/health") &&
			endpoint(config.ENGINE_JOBS_ORIGIN, cadencePath) &&
			text(config.ENGINE_ACCESS_CLIENT_ID) &&
			text(config.ENGINE_ACCESS_CLIENT_SECRET) &&
			pingPattern.test(config.UPTIME_HEALTHCHECKS_PING_URL ?? ""),
	);
}

export async function ping(
	config: ProbeConfig,
	fetcher: typeof fetch,
	down: boolean,
	body: string,
) {
	const url = config.UPTIME_HEALTHCHECKS_PING_URL;
	if (!url || !pingPattern.test(url))
		throw new Error("Healthchecks ping URL is unconfigured");
	const response = await fetcher(down ? `${url}/fail` : url, {
		method: "POST",
		body,
		redirect: "manual",
		signal: AbortSignal.timeout(8_000),
	});
	if (!response.ok || (await response.text()).trim() !== "OK")
		throw new Error("Healthchecks did not accept the ping");
}
