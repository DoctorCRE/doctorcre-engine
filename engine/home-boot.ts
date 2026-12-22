import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { readFirstTimeSenders } from "./activity/first-time-senders.ts";
import { Refusal, refuse } from "./answer.ts";
import { actionableDocAttention } from "./attention-sweeps.ts";
import { readCalendarMeetings } from "./calendar/range.ts";
import { readNextCalendarDates } from "./deals/calendar.ts";
import { readHomeDeals } from "./deals/next-read.ts";
import { handledDays } from "./doc-handled.ts";
import { docWorkPauseOffers } from "./doc-preference-learning.ts";
import { readWatches } from "./doc-watches.ts";
import { listWork } from "./doc-work.ts";
import { listReadyDocWork } from "./doc-work-decisions.ts";
import { readRankedDesk, readRankedOwnerReads } from "./doc-work-routes.ts";
import { failureKind } from "./failure.ts";
import { readHeldSteps } from "./held-steps.ts";
import {
	readHomeInbox,
	readSnapshotBundle,
	type SnapshotBundle,
} from "./home-inbox.ts";
import { readHomeDealDecisions } from "./home-inbox-review.ts";
import { readHomePartnerActivity } from "./home-partner-activity.ts";
import { readHomeToday } from "./home-today.ts";
import { readDailyOutreach } from "./lead-management/daily-outreach.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { type Stamp, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import { SaveRefusal } from "./save.ts";

type Tx = Transaction<DB>;
// Each answer is keyed by the App read it stands in for and matches that route's body.
type Reads = Record<string, unknown>;
type OnSection = (path: string, body: unknown) => void;
type Lane = (onSection?: OnSection) => Promise<Reads>;
type OwnerHead = {
	doc: Awaited<ReturnType<typeof actionableDocAttention>> | undefined;
	ranked: Awaited<ReturnType<typeof readRankedOwnerReads>>;
};

const api = "/api/engine/";
// Keep concurrent Neon/Hyperdrive connections bounded below Workers' 6-connection cap.
const MAX_BOOT_CONCURRENCY = 5;
const laneAborted = Symbol("laneAborted");

// Reusing one savepoint name avoids a separate RELEASE SAVEPOINT RTT per section;
// the final read in a lane needs no savepoint and rolls back via laneAborted on error.
async function attemptSection<T>(
	tx: Tx,
	section: string,
	read: () => Promise<T>,
	keepOpen: boolean,
): Promise<T | undefined> {
	if (keepOpen) await sql`savepoint boot_section`.execute(tx);
	try {
		return await read();
	} catch (error) {
		if (error instanceof SaveRefusal) throw error;
		console.warn("Home section unavailable", {
			section,
			failure: failureKind(error),
		});
		if (keepOpen) {
			await sql`rollback to savepoint boot_section`.execute(tx);
			return undefined;
		}
		throw laneAborted;
	}
}

// A failed read is left out, so the App asks its own route for it.
function laneBoot(tx: Tx, reads: Reads, onSection?: OnSection) {
	return {
		attempt: <T>(section: string, read: () => Promise<T>, keepOpen = true) =>
			attemptSection(tx, section, read, keepOpen),
		put: async <T>(path: string, read: () => Promise<T>, keepOpen = true) => {
			const result = await attemptSection(tx, path, read, keepOpen);
			if (result != null && !(result instanceof Refusal)) {
				const key = api + path;
				reads[key] = result;
				onSection?.(key, result);
			}
			return result;
		},
	};
}

async function runOwnerLane(
	writer: string,
	stamp: Stamp,
	mode: "job" | "save",
	run: (tx: Tx, owner: string, reads: Reads) => Promise<void>,
): Promise<Reads> {
	const reads: Reads = {};
	try {
		await nextTransaction(writer, mode, async (tx) => {
			const owner = await stampNextSave(tx, stamp);
			if (!owner)
				throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
			await run(tx, owner, reads);
		});
	} catch (error) {
		if (error !== laneAborted) throw error;
	}
	return reads;
}

async function runPartnerLane(
	reader: string,
	partner: string,
	run: (db: Tx, id: string, reads: Reads) => Promise<void>,
): Promise<Reads> {
	const reads: Reads = {};
	try {
		await nextPartnerRead(reader, partner, async (db, id) => {
			if (!id) throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
			await run(db, id, reads);
		});
	} catch (error) {
		if (error !== laneAborted) throw error;
	}
	return reads;
}

async function runBounded(
	limit: number,
	lanes: Lane[],
	onSection?: OnSection,
): Promise<Reads> {
	const merged: Reads = {};
	const queue = [...lanes];
	let failure: unknown;
	const publish: OnSection | undefined =
		onSection &&
		((path, body) => {
			if (failure === undefined) onSection(path, body);
		});
	const drain = async (): Promise<void> => {
		if (failure !== undefined) return;
		const lane = queue.shift();
		if (!lane) return;
		try {
			Object.assign(merged, await lane(publish));
		} catch (error) {
			failure ??= error;
			return;
		}
		return drain();
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, lanes.length) }, () => drain()),
	);
	if (failure !== undefined) throw failure;
	return merged;
}

async function streamBoot(
	signal: AbortSignal,
	lanes: Lane[],
): Promise<ReadableStream<Uint8Array>> {
	const ready = Promise.withResolvers<void>();
	const encoder = new TextEncoder();
	let output: ReadableStreamDefaultController<Uint8Array> | undefined;
	const stop = () => {
		output = undefined;
		signal.removeEventListener("abort", abort);
	};
	const abort = () => {
		output?.close();
		stop();
	};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			output = controller;
		},
		cancel: stop,
	});
	if (signal.aborted) abort();
	else signal.addEventListener("abort", abort, { once: true });

	void runBounded(MAX_BOOT_CONCURRENCY, lanes, (path, body) => {
		if (!output) return;
		output.enqueue(encoder.encode(`${JSON.stringify({ path, body })}\n`));
		ready.resolve();
	}).then(
		() => {
			abort();
			ready.resolve();
		},
		(error: unknown) => {
			output?.error(error);
			stop();
			ready.reject(error);
		},
	);
	await ready.promise;
	return stream;
}

export const homeBoot = new Hono<
	NextSaveEnv &
		DatabaseEnv & {
			Variables: Partial<PartnerSessionEnv["Variables"]>;
		}
>().get("/home/boot", async (c) => {
	c.header("Cache-Control", "private, no-store");
	const writer = c.env.DATABASE_WRITER?.connectionString;
	const reader = c.env.DATABASE?.connectionString;
	if (!writer || !reader)
		return refuse(c, new Refusal(503, "database_unavailable"));
	const partner = c.get("partner").slug;
	const stamp = c.get("stamp");
	const readOnly = c.get("partnerSession")?.readOnly === true;
	const at = new Date().toISOString();

	const ownerHead = Promise.withResolvers<OwnerHead | undefined>();
	const snapshotReady = Promise.withResolvers<SnapshotBundle | undefined>();
	const needOwner = async () => {
		const ready = await ownerHead.promise;
		if (!ready) throw new Error("Owner reads unavailable");
		return ready;
	};

	const lanes: Lane[] = [
		(onSection) =>
			runOwnerLane(writer, stamp, "job", async (tx, owner, reads) => {
				const { attempt, put } = laneBoot(tx, reads, onSection);
				const doc = readOnly
					? undefined
					: await attempt("doc_attention", () =>
							actionableDocAttention(tx, owner, at),
						);
				const ranked = await attempt("doc_ranked_owner", () =>
					readRankedOwnerReads(tx, at, true),
				);
				ownerHead.resolve(
					ranked && (readOnly || doc) ? { doc, ranked } : undefined,
				);
				await put("doc/work/ready", () =>
					listReadyDocWork(tx, { includeWeekly: true }),
				);
				await put("doc/work", () => listWork(tx, true));
				await put("doc/work/pause-offers", () => docWorkPauseOffers(tx), false);
			}).finally(() => ownerHead.resolve(undefined)),
		(onSection) =>
			runPartnerLane(reader, partner, async (db, id, reads) => {
				const { attempt, put } = laneBoot(db, reads, onSection);
				const snapshot = await attempt("home_snapshot", () =>
					readSnapshotBundle(db, id, at),
				);
				snapshotReady.resolve(snapshot);
				await put("deals/home-context", () => readHomeDeals(db));
				await put(
					"home/inbox?view=dashboard&contract=home-inbox.v6",
					async () => {
						const { doc, ranked } = await needOwner();
						return readHomeInbox(db, id, "home-inbox.v6", at, {
							bundle: snapshot,
							...(doc
								? {
										doc: Promise.resolve(doc),
										loadApprovedWork: async () => ranked.approvedWork,
									}
								: { approvedWork: ranked.approvedWork }),
						});
					},
					false,
				);
			}).finally(() => snapshotReady.resolve(undefined)),
		(onSection) =>
			runPartnerLane(reader, partner, async (db, id, reads) => {
				const { put } = laneBoot(db, reads, onSection);
				await put("calendar/critical-dates", () =>
					readNextCalendarDates(db, id, at),
				);
				await put("home/partner-activity", () =>
					readHomePartnerActivity(db, id, at),
				);
				await put(
					"doc/work/ranked",
					async () => {
						const [snapshot, { ranked }] = await Promise.all([
							snapshotReady.promise,
							needOwner(),
						]);
						return readRankedDesk(
							db,
							id,
							partner,
							at,
							Promise.resolve(ranked),
							true,
							snapshot,
						);
					},
					false,
				);
			}),
		(onSection) =>
			runPartnerLane(reader, partner, async (db, id, reads) => {
				const { put } = laneBoot(db, reads, onSection);
				const today = await put("home/today", () =>
					readHomeToday(db, id, "all", at),
				);
				if (today && !(today instanceof Refusal)) {
					const day = today.meetings.agenda_date;
					await put(
						`calendar/meetings?${new URLSearchParams({ from: day, to: day })}`,
						() => readCalendarMeetings(db, id, { from: day, to: day }, at),
					);
				}
				await put("home/held-steps", () => readHeldSteps(db));
				await put(
					"lead-management/outreach/daily-batch",
					() => readDailyOutreach(db, id),
					false,
				);
			}),
		(onSection) =>
			runOwnerLane(writer, stamp, "job", async (tx, owner, reads) => {
				const { attempt, put } = laneBoot(tx, reads, onSection);
				await put("doc/deal-decisions", () =>
					readHomeDealDecisions(tx, owner, at),
				);
				await put("home/first-time-senders", () => readFirstTimeSenders(tx));
				const [today, yesterday] =
					(await attempt(
						"doc/handled?view=updates",
						() => handledDays(tx, undefined, 2, true, !readOnly),
						false,
					)) ?? [];
				const shown =
					today && (await put("doc/handled?view=updates", today.read, false));
				if (
					yesterday &&
					shown &&
					!shown.items.length &&
					!shown.home_notes?.length
				)
					await put(
						`doc/handled?view=updates&day=${yesterday.day}`,
						yesterday.read,
						false,
					);
			}),
		(onSection) =>
			runOwnerLane(
				writer,
				stamp,
				readOnly ? "job" : "save",
				async (tx, _owner, reads) => {
					const { put } = laneBoot(tx, reads, onSection);
					await put(
						"doc/watches?view=decisions",
						async () => ({
							items: await readWatches(tx, at, false, true, readOnly),
							choices: [],
						}),
						false,
					);
				},
			),
	];

	try {
		if (c.req.header("accept")?.includes("application/x-ndjson")) {
			return c.body(await streamBoot(c.req.raw.signal, lanes), 200, {
				"Content-Type": "application/x-ndjson; charset=utf-8",
				"X-Content-Type-Options": "nosniff",
			});
		}
		return c.json(await runBounded(MAX_BOOT_CONCURRENCY, lanes));
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
});
