import { randomUUID } from "node:crypto";
import {
	mkdir,
	mkdtempDisposable,
	readFile,
	rename,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import {
	RADAR_BATCH_LIMIT,
	RADAR_INGEST_VERSION,
	type RadarIngestBatch,
	type RadarIngestItem,
	type RadarRecent,
	type RadarSource,
} from "../../shared/territory-radar.ts";
import { readArcgisSource } from "./adapters/arcgis-rest.ts";
import { readCivicClerkSource } from "./adapters/civicclerk.ts";
import { readHtmlIndexSource } from "./adapters/html-index.ts";
import { readNwfwmdSource } from "./adapters/nwfwmd-json.ts";
import { readRssSource } from "./adapters/rss.ts";
import { readShpdaSource } from "./adapters/shpda-http.ts";
import { agendaBudget, createAgendaReader } from "./agenda-text.ts";
import { classifySignal } from "./classify.ts";
import { dedupeBatch, fingerprintFor } from "./dedupe.ts";
import { claudeEditor, composeEdition, type RadarEditor } from "./edition.ts";
import { territoryRadarClient } from "./engine-client.ts";
import { reportJobHeartbeat, withJobHeartbeat } from "./heartbeat.ts";
import {
	createRadarHttp,
	type RadarHttp,
	type RadarLookup,
	type RadarSignal,
	type RadarValidators,
	readSource,
} from "./http.ts";
import { placeSignal } from "./place.ts";

function readAdapter(
	source: RadarSource,
	http: RadarHttp,
	startedAt: string,
	validators?: RadarValidators,
) {
	switch (source.adapter) {
		case "arcgis-rest":
			return readArcgisSource(source, http, startedAt);
		case "civicclerk":
			return readCivicClerkSource(source, http, startedAt);
		case "html-index":
			return readHtmlIndexSource(source, http, startedAt);
		case "nwfwmd-json":
			return readNwfwmdSource(source, http);
		case "rss":
			return readRssSource(source, http, validators);
		case "shpda-http":
			return readShpdaSource(source, http);
	}
}

type Candidate = Pick<RadarIngestItem, "fingerprint" | "title"> &
	NonNullable<ReturnType<typeof placeSignal>> & {
		source: RadarSource;
		signal: RadarSignal;
	};

function batchItems(
	items: Candidate[],
	recent: RadarRecent["items"],
	detected_at: string,
): RadarIngestItem[] {
	const { stories } = dedupeBatch({ items, recent });
	const byFingerprint = new Map<string, Candidate>();
	for (const item of items) {
		if (byFingerprint.size === RADAR_BATCH_LIMIT) break;
		if (!byFingerprint.has(item.fingerprint))
			byFingerprint.set(item.fingerprint, item);
	}
	const fingerprintsByStory = new Map<string, Set<string>>();
	const previous = new Map<string, RadarRecent["items"][number]["stage"]>();
	function remember(story_key: string, fingerprint: string) {
		const fingerprints =
			fingerprintsByStory.get(story_key) ?? new Set<string>();
		fingerprints.add(fingerprint);
		fingerprintsByStory.set(story_key, fingerprints);
	}
	for (const item of recent) {
		remember(item.story_key, item.fingerprint);
		if (!previous.has(item.fingerprint))
			previous.set(item.fingerprint, item.stage);
	}
	for (const fingerprint of byFingerprint.keys()) {
		remember(stories[fingerprint] ?? fingerprint, fingerprint);
	}
	return Array.from(
		byFingerprint.values(),
		({
			source,
			signal,
			fingerprint,
			corridor,
			market_id,
			county_fips,
			zip,
			title,
		}) => {
			const story_key = stories[fingerprint] ?? fingerprint;
			const summary = signal.summary ?? "";
			const input = { ...signal, summary, source, detected_at };
			const { stage } = classifySignal(input);
			const priorStage = previous.get(fingerprint);
			const classification = classifySignal({
				...input,
				changed_this_week: priorStage !== undefined && priorStage !== stage,
				corroborations: (fingerprintsByStory.get(story_key)?.size ?? 1) - 1,
			});
			return {
				fingerprint,
				story_key,
				source_id: source.id,
				external_id: signal.external_id,
				corridor,
				market_id,
				jurisdiction: signal.jurisdiction ?? source.jurisdiction,
				...classification,
				signal_tier: source.signal_tier,
				title,
				summary,
				location_text: signal.location_text?.slice(0, 200) ?? null,
				county_fips,
				zip,
				parcel_id: signal.parcel_id?.trim().slice(0, 80).trimEnd() || null,
				source_url: signal.source_url,
				source_name: source.name,
				published_at: signal.published_at ?? null,
				detected_at,
			};
		},
	);
}

function agendaDate(signal: RadarSignal) {
	const text = signal.published_at ?? `${signal.title} ${signal.source_url}`;
	const iso = /(20\d\d)[-_/](\d\d?)[-_/](\d\d?)/.exec(text);
	const us = /(\d\d?)[-_/]?(\d\d?)[-_/]?(20\d\d)/.exec(text);
	if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
	if (us) return Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2]));
	return 0;
}

function agendaOrder(a: RadarSignal, b: RadarSignal) {
	const planning = /planning|zoning|development review|CON application/i;
	return (
		agendaDate(b) - agendaDate(a) ||
		Number(planning.test(b.title)) - Number(planning.test(a.title))
	);
}

export async function runWeekly({
	env,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
	lookup,
	validators = new Map<string, RadarValidators>(),
}: {
	env: Record<string, string | undefined>;
	fetcher?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	lookup?: RadarLookup;
	validators?: Map<string, RadarValidators>;
}) {
	const run_key = randomUUID();
	const started_at = new Date(now()).toISOString();
	const engine = territoryRadarClient(env, fetcher, sleep);
	const http = createRadarHttp({ fetcher, now, sleep, lookup });
	const budget = agendaBudget();
	const registry = await engine.sources();
	const sources: RadarIngestBatch["sources"] = [];
	const items: Candidate[] = [];
	const nextValidators = new Map<string, RadarValidators>();

	const documentSources = new Set(
		registry.sources.filter(({ adapter }) =>
			["html-index", "civicclerk", "shpda-http"].includes(adapter),
		),
	);
	for (const source of registry.sources) {
		const readAgenda = createAgendaReader(
			{ http },
			budget,
			Math.max(1, documentSources.size),
		);
		documentSources.delete(source);
		const read = await readAdapter(
			source,
			http,
			started_at,
			validators.get(source.id),
		);
		const result =
			read.status !== "ok"
				? read
				: await readSource(async () => {
						const signals = read.signals.filter((signal) => !signal.pdf);
						const documents = read.signals
							.filter((signal) => signal.pdf)
							.sort(agendaOrder);
						for (const document of documents)
							signals.push(
								...(await readAgenda(document, {
									confidence: source.default_confidence,
									detected_at: started_at,
								})),
							);
						return { ...read, signals };
					});
		sources.push({
			source_id: source.id,
			status: result.status,
			error_kind: result.error_kind,
			items_seen: result.signals.length,
		});
		if (result.status === "ok" && result.validators)
			nextValidators.set(source.id, result.validators);
		for (const raw of result.signals) {
			const signal = {
				...raw,
				title: raw.title.slice(0, 200),
				summary: (raw.summary ?? "").slice(0, 1000),
			};
			if (
				!classifySignal({ ...signal, source, detected_at: started_at })
					.relevance
			)
				continue;
			const place = placeSignal({ source, signal, markets: registry.markets });
			if (!place) continue;
			items.push({
				...place,
				fingerprint: fingerprintFor({
					source_id: source.id,
					external_id: signal.external_id,
				}),
				title: signal.title,
				source,
				signal,
			});
		}
	}

	const recent = await engine.recent();
	const collected = batchItems(items, recent.items, started_at);
	const receipt = await engine.ingest({
		schema_version: RADAR_INGEST_VERSION,
		run_key,
		collector_version: "territory-radar-collector.v1",
		started_at,
		finished_at: new Date(now()).toISOString(),
		sources,
		items: collected,
	});
	for (const [source, value] of nextValidators) validators.set(source, value);
	return receipt;
}

/** Publishes the week's editorial edition; any failure leaves the Engine's plain paper and never fails the harvest. */
export async function runEdition({
	env,
	editor,
	fetcher = fetch,
	now = Date.now,
	sleep = setTimeout,
}: {
	env: Record<string, string | undefined>;
	editor: RadarEditor | null;
	fetcher?: typeof fetch;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}) {
	try {
		if (!editor) return { edition: "skipped", reason: "editor_not_configured" };
		const engine = territoryRadarClient(env, fetcher, sleep);
		const input = await engine.editionInput();
		const composed = await composeEdition({
			input,
			editor,
			now: new Date(now()),
		});
		if ("reason" in composed)
			return { edition: "skipped", week_of: input.week_of, ...composed };
		return {
			edition: "published",
			...(await engine.publishEdition(input.week_of, composed.edition)),
		};
	} catch (error) {
		return {
			edition: "skipped",
			reason: error instanceof Error ? error.message : "edition_failed",
		};
	}
}

async function weekly() {
	const directory = join(
		homedir(),
		"Library",
		"Application Support",
		"DoctorCRE",
		"Territory Radar",
	);
	const file = join(directory, "rss-validators.json");
	const previous = await readFile(file, "utf8").catch((error: unknown) => {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return "{}";
		throw error;
	});
	const validators = new Map(
		Object.entries(
			z
				.record(
					z.string(),
					z.strictObject({
						etag: z.string().exactOptional(),
						lastModified: z.string().exactOptional(),
					}),
				)
				.parse(JSON.parse(previous)),
		),
	);
	const receipt = await runWeekly({ env: process.env, validators });
	await mkdir(directory, { recursive: true, mode: 0o700 });
	await using temporary = await mkdtempDisposable(
		join(directory, ".validators-"),
	);
	const next = join(temporary.path, "rss-validators.json");
	await writeFile(next, JSON.stringify(Object.fromEntries(validators)), {
		mode: 0o600,
	});
	await rename(next, file);
	return receipt;
}

export async function runCli(
	argv: string[],
	{
		env = process.env,
		now = Date.now,
		runWeeklyFn = weekly,
		runEditionFn = runEdition,
		reportHeartbeat = reportJobHeartbeat,
		write = (line: string) => {
			process.stdout.write(line);
		},
	}: {
		env?: Record<string, string | undefined>;
		now?: () => number;
		runWeeklyFn?: () => Promise<Awaited<ReturnType<typeof runWeekly>>>;
		runEditionFn?: typeof runEdition;
		reportHeartbeat?: typeof reportJobHeartbeat;
		write?: (line: string) => void;
	} = {},
) {
	const command = argv[0];
	if (command !== "weekly" && command !== "edition")
		throw new Error("Usage: runtime.ts weekly|edition");
	const jobName =
		command === "weekly"
			? "territory_radar_collector"
			: "territory_radar_edition";
	const expectedIntervalMinutes = command === "weekly" ? 10_080 : undefined;
	await withJobHeartbeat(
		{ env, jobName, expectedIntervalMinutes, reportHeartbeat, now },
		async () => {
			const receipt = command === "weekly" ? await runWeeklyFn() : undefined;
			const binary = env.TERRITORY_RADAR_CLAUDE;
			const edition = await runEditionFn({
				env,
				editor: binary ? claudeEditor(binary) : null,
			});
			write(`${JSON.stringify({ ...receipt, ...edition })}\n`);
		},
	);
}

if (import.meta.main) await runCli(process.argv.slice(2));
