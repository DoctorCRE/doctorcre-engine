import { randomUUID } from "node:crypto";
import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { parseCoStar } from "../../shared/costar-csv.ts";
import { parseFlDohLicenses } from "../../shared/fl-doh-csv.ts";
import { LEAD_RADAR_INGEST_VERSION } from "../../shared/lead-management.ts";
import type { LeadRadarItem } from "../../shared/lead-management-wire.ts";
import {
	reportJobHeartbeat,
	withJobHeartbeat,
} from "../territory-radar/heartbeat.ts";
import {
	type LeadRadarClient,
	leadRadarClient,
	prepareDailyBatch,
} from "./engine-client.ts";
import { runEnrichContacts } from "./enrich-contact.ts";
import {
	cmsUrl,
	NPPES_INDEX_URL,
	NPPES_SOURCE_ID,
	readNppesZip,
	selectWeeklyFile,
} from "./nppes.ts";
import { PECOS_SOURCE_ID, runPecosQuarterly } from "./pecos.ts";
import { runSunbizDaily, SUNBIZ_SOURCE_ID } from "./sunbiz.ts";
import {
	type EmailCheck,
	HttpApiVerifier,
	LocalMxVerifier,
	type ResolveMx,
	verifierFromEnv,
} from "./verify-email.ts";

const NPPES_ZIP_MAX = 256 * 2 ** 20;
const INGEST_CHUNK_SIZE = 250;
const EMAIL_PASS_LIMIT = 500;
const COSTAR_SOURCE_ID = "costar-lease-csv";
const FL_DOH_SOURCE_ID = "fl-doh-licensure";

type Runtime = {
	env: Record<string, string | undefined>;
	fetcher?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
};

type SourceCollection = {
	engine: LeadRadarClient;
	fetcher: typeof fetch;
	now: () => number;
	started: number;
	ingest: (items: LeadRadarItem[]) => ReturnType<typeof ingestAll>;
};

async function cmsBody(fetcher: typeof fetch, address: string) {
	const response = await fetcher(cmsUrl(address), {
		redirect: "manual",
		signal: AbortSignal.timeout(600_000),
	});
	if (
		!response.ok ||
		Number(response.headers.get("content-length")) > NPPES_ZIP_MAX
	) {
		await response.body?.cancel();
		throw new Error(`nppes_download_failed ${response.status}`);
	}
	const body = new Uint8Array(await response.arrayBuffer());
	if (body.byteLength > NPPES_ZIP_MAX) throw new Error("nppes_file_too_large");
	return body;
}

async function ingestAll(
	engine: LeadRadarClient,
	source_id: string,
	items: LeadRadarItem[],
	started_at: string,
	now: () => number,
) {
	const receipts = [];
	for (let at = 0; at === 0 || at < items.length; at += INGEST_CHUNK_SIZE)
		receipts.push(
			await engine.ingest({
				schema_version: LEAD_RADAR_INGEST_VERSION,
				run_key: randomUUID(),
				source_id,
				started_at,
				finished_at: new Date(now()).toISOString(),
				items: items.slice(at, at + INGEST_CHUNK_SIZE),
			}),
		);
	return receipts;
}

async function runSource<T>(
	{ env, fetcher = fetch, now = Date.now, sleep = setTimeout }: Runtime,
	source_id: string,
	collect: (context: SourceCollection) => Promise<T>,
) {
	const engine = leadRadarClient(env, fetcher, sleep);
	const started = now();
	const started_at = new Date(started).toISOString();
	const ingest = (items: LeadRadarItem[]) =>
		ingestAll(engine, source_id, items, started_at, now);
	try {
		return await collect({ engine, fetcher, now, started, ingest });
	} catch (collectorError) {
		try {
			await engine.ingest({
				schema_version: LEAD_RADAR_INGEST_VERSION,
				run_key: randomUUID(),
				source_id,
				started_at,
				finished_at: new Date(now()).toISOString(),
				status: "failed",
				items: [],
			});
		} catch (reportError) {
			throw new AggregateError(
				[collectorError, reportError],
				"Lead Radar failure report failed",
			);
		}
		throw collectorError;
	}
}

export function runNppesWeekly(runtime: Runtime) {
	return runSource(
		runtime,
		NPPES_SOURCE_ID,
		async ({ fetcher, now, ingest }) => {
			const index = new TextDecoder().decode(
				await cmsBody(fetcher, NPPES_INDEX_URL),
			);
			const file = selectWeeklyFile(index, now());
			return ingest(readNppesZip(await cmsBody(fetcher, file.url), file));
		},
	);
}

export async function runCostarImport({
	env,
	csv,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
}: Runtime & { csv: string }) {
	const started_at = new Date(now()).toISOString();
	const engine = leadRadarClient(env, fetcher, sleep);
	const { items, skipped } = parseCoStar(csv, new Date(started_at));
	const receipts = await ingestAll(
		engine,
		COSTAR_SOURCE_ID,
		items,
		started_at,
		now,
	);
	return { receipts, skipped };
}

export async function runFlDohImport({
	env,
	csv,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
}: Runtime & { csv: string }) {
	const started_at = new Date(now()).toISOString();
	const { items, read, kept, skipped } = parseFlDohLicenses(
		csv,
		new Date(started_at),
	);
	const runs = items.length
		? await ingestAll(
				leadRadarClient(env, fetcher, sleep),
				FL_DOH_SOURCE_ID,
				items,
				started_at,
				now,
			)
		: [];
	return { runs, read, kept, skipped };
}

export async function runVerifyEmails({
	env,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
	resolveMx = dnsResolveMx,
	upgrade = false,
}: Runtime & { resolveMx?: ResolveMx; upgrade?: boolean }) {
	const engine = leadRadarClient(env, fetcher, sleep);
	const verifier = upgrade
		? verifierFromEnv(env, { fetcher, resolveMx, now })
		: new LocalMxVerifier(resolveMx, now);
	if (upgrade && !(verifier instanceof HttpApiVerifier)) return null;
	const emails = upgrade
		? await engine.enrolledEmails()
		: await engine.pendingEmails(EMAIL_PASS_LIMIT);
	const checks: EmailCheck[] = [];
	for (const email of emails) {
		const check = await verifier.verify(email);
		if (check) checks.push(check);
	}
	const receipt = checks.length ? await engine.recordEmailChecks(checks) : null;
	return {
		checked: checks.length,
		undecided: emails.length - checks.length,
		receipt,
	};
}

function collectPecos(runtime: Runtime) {
	return runSource(
		runtime,
		PECOS_SOURCE_ID,
		async ({ engine, fetcher, ingest }) =>
			runPecosQuarterly({
				fetcher,
				lastOkAt: await engine.lastOkAt(PECOS_SOURCE_ID),
				ingest,
			}),
	);
}

function collectSunbiz(runtime: Runtime) {
	return runSource(
		runtime,
		SUNBIZ_SOURCE_ID,
		async ({ engine, started, ingest }) =>
			runSunbizDaily({
				env: runtime.env,
				now: started,
				lastOkAt: await engine.lastOkAt(SUNBIZ_SOURCE_ID),
				ingest,
			}),
	);
}

function collectContacts(runtime: Runtime) {
	return runSource(
		runtime,
		"practice-website",
		async ({ engine, fetcher, now, ingest }) => {
			const result = await runEnrichContacts({
				engine,
				verifier: verifierFromEnv(
					{},
					{ fetcher, resolveMx: dnsResolveMx, now },
				),
			});
			// Contact updates are saved through the enrichment endpoint.
			await ingest([]);
			return result;
		},
	);
}

/** Drafts each partner's batch for Home approval; the log keeps counts, never names. */
export async function runDailyOutreach({
	env,
	fetcher = fetch,
	sleep = setTimeout,
}: Runtime) {
	const partners = (env.LEAD_OUTREACH_PARTNERS ?? "joe")
		.split(",")
		.map((slug) => slug.trim())
		.filter(Boolean);
	const batches = [];
	for (const partner of partners) {
		const batch = await prepareDailyBatch(env, fetcher, sleep, partner);
		batches.push({ partner, state: batch.state, drafts: batch.drafts.length });
	}
	return batches;
}

const print = (value: unknown) =>
	process.stdout.write(`${JSON.stringify(value)}\n`);

function failureCode(name: string, error: unknown) {
	return typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string"
		? error.code
		: `${name}_failed`;
}

async function runScheduled(jobs: Record<string, () => Promise<unknown>>) {
	const failures: Error[] = [];
	const codes: string[] = [];
	for (const [name, run] of Object.entries(jobs)) {
		try {
			const result = await run();
			if (result !== null) print({ [name]: result });
		} catch (error) {
			failures.push(new Error(`${name} failed`, { cause: error }));
			codes.push(failureCode(name, error));
		}
	}
	// Job Health keeps one failure kind, so it names every collector that failed.
	if (failures.length)
		throw Object.assign(
			new AggregateError(failures, "Lead Radar jobs failed"),
			{ code: codes.join(":").slice(0, 80) },
		);
}

export function runWeekly(runtime: Runtime) {
	return runScheduled({
		nppes: () => runNppesWeekly(runtime),
		pecos: () => collectPecos(runtime),
		email_checks: () => runVerifyEmails(runtime),
	});
}

export function runDaily(runtime: Runtime) {
	return runScheduled({
		sunbiz: () => collectSunbiz(runtime),
		contacts: () => collectContacts(runtime),
		email_checks: () => runVerifyEmails(runtime),
		enrolled_email_checks: () => runVerifyEmails({ ...runtime, upgrade: true }),
		daily_outreach: () => runDailyOutreach(runtime),
	});
}

export async function runCli(
	argv: string[],
	{
		env = process.env,
		now = Date.now,
		runWeeklyFn = runWeekly,
		runDailyFn = runDaily,
		reportHeartbeat = reportJobHeartbeat,
	}: {
		env?: Record<string, string | undefined>;
		now?: () => number;
		runWeeklyFn?: typeof runWeekly;
		runDailyFn?: typeof runDaily;
		reportHeartbeat?: typeof reportJobHeartbeat;
	} = {},
) {
	const [command, file] = argv;
	if (command === "weekly") {
		await withJobHeartbeat(
			{
				env,
				jobName: "lead_radar_weekly",
				expectedIntervalMinutes: 10_080,
				reportHeartbeat,
				now,
			},
			() => runWeeklyFn({ env }),
		);
	} else if (command === "daily") {
		await withJobHeartbeat(
			{
				env,
				jobName: "lead_radar_daily",
				expectedIntervalMinutes: 2_880,
				reportHeartbeat,
				now,
			},
			() => runDailyFn({ env }),
		);
	} else if (command === "import-costar" && file) {
		print(await runCostarImport({ env, csv: await readFile(file, "utf8") }));
	} else if (command === "import-fl-doh" && file) {
		print(await runFlDohImport({ env, csv: await readFile(file, "utf8") }));
	} else if (command === "verify-emails") {
		print(await runVerifyEmails({ env }));
	} else {
		throw new Error(
			"Usage: runtime.ts weekly | daily | import-costar <file.csv> | import-fl-doh <file> | verify-emails",
		);
	}
}

if (import.meta.main) await runCli(process.argv.slice(2));
