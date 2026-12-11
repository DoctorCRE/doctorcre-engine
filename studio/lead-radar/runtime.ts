import { randomUUID } from "node:crypto";
import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import {
	LEAD_RADAR_BATCH_LIMIT,
	LEAD_RADAR_INGEST_VERSION,
} from "../../shared/lead-management.ts";
import {
	COSTAR_SOURCE_ID,
	type LeadRadarItem,
	readCostarCsv,
} from "./costar-csv.ts";
import { type LeadRadarClient, leadRadarClient } from "./engine-client.ts";
import {
	cmsUrl,
	NPPES_INDEX_URL,
	NPPES_SOURCE_ID,
	readNppesZip,
	selectWeeklyFile,
} from "./nppes.ts";
import {
	type EmailCheck,
	type ResolveMx,
	verifierFromEnv,
} from "./verify-email.ts";

const NPPES_ZIP_MAX = 256 * 2 ** 20;
const EMAIL_PASS_LIMIT = 500;

type Runtime = {
	env: Record<string, string | undefined>;
	fetcher?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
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
	for (let at = 0; at === 0 || at < items.length; at += LEAD_RADAR_BATCH_LIMIT)
		receipts.push(
			await engine.ingest({
				schema_version: LEAD_RADAR_INGEST_VERSION,
				run_key: randomUUID(),
				source_id,
				started_at,
				finished_at: new Date(now()).toISOString(),
				items: items.slice(at, at + LEAD_RADAR_BATCH_LIMIT),
			}),
		);
	return receipts;
}

export async function runNppesWeekly({
	env,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
}: Runtime) {
	const started_at = new Date(now()).toISOString();
	const engine = leadRadarClient(env, fetcher, sleep);
	const index = new TextDecoder().decode(
		await cmsBody(fetcher, NPPES_INDEX_URL),
	);
	const file = selectWeeklyFile(index, now());
	const items = readNppesZip(await cmsBody(fetcher, file.url), file);
	return ingestAll(engine, NPPES_SOURCE_ID, items, started_at, now);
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
	const { items, skipped } = readCostarCsv(csv, new Date(now()));
	const receipts = await ingestAll(
		engine,
		COSTAR_SOURCE_ID,
		items,
		started_at,
		now,
	);
	return { receipts, skipped };
}

export async function runVerifyEmails({
	env,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
	resolveMx = dnsResolveMx,
}: Runtime & { resolveMx?: ResolveMx }) {
	const engine = leadRadarClient(env, fetcher, sleep);
	const verifier = verifierFromEnv(env, { fetcher, resolveMx, now });
	const emails = await engine.pendingEmails(EMAIL_PASS_LIMIT);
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

async function main() {
	const [command, file] = process.argv.slice(2);
	const env = process.env;
	const print = (value: unknown) =>
		process.stdout.write(`${JSON.stringify(value)}\n`);
	if (command === "weekly") {
		print(await runNppesWeekly({ env }));
		print(await runVerifyEmails({ env }));
	} else if (command === "import-costar" && file) {
		print(await runCostarImport({ env, csv: await readFile(file, "utf8") }));
	} else if (command === "verify-emails") {
		print(await runVerifyEmails({ env }));
	} else {
		throw new Error(
			"Usage: runtime.ts weekly | import-costar <file.csv> | verify-emails",
		);
	}
}

if (import.meta.main) await main();
