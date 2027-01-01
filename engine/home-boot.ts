import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { readFirstTimeSenders } from "./activity/first-time-senders.ts";
import { Refusal, refuse } from "./answer.ts";
import { actionableDocAttention } from "./attention-sweeps.ts";
import { readCalendarMeetings } from "./calendar/range.ts";
import { readNextCalendarDates } from "./deals/calendar.ts";
import { readHomeDeals } from "./deals/next-read.ts";
import {
	allRecordActs,
	handledDays,
	handledToday,
	handledWeek,
} from "./doc-handled.ts";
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
import { readHomeDealDecisions } from "./home-inbox-priorities.ts";
import { readHomePartnerActivity } from "./home-partner-activity.ts";
import { readHomeToday } from "./home-today.ts";
import { readDailyOutreach } from "./lead-management/daily-outreach.ts";
import { readNextLeadCallList } from "./leads/board.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import { SaveRefusal } from "./save.ts";

type Tx = Transaction<DB>;
// Each answer is keyed by the App read it stands in for and matches that route's body.
type Reads = Record<string, unknown>;
type SectionRead<T> = (tx: Tx, id: string, at: string) => Promise<T>;
type OnSection = (path: string, body: unknown) => void;
type Lane = [
	mode: "read" | "job" | "save",
	read: (boot: ReturnType<typeof laneBoot>) => Promise<void>,
	settle?: () => void,
];
type OwnerHead = {
	doc: Awaited<ReturnType<typeof actionableDocAttention>> | undefined;
	ranked: Awaited<ReturnType<typeof readRankedOwnerReads>>;
};

// Keep concurrent Neon/Hyperdrive connections bounded below Workers' 6-connection cap.
const MAX_BOOT_CONCURRENCY = 5;
const laneAborted = Symbol("laneAborted");

// Reusing one savepoint name avoids a separate RELEASE SAVEPOINT RTT per section;
// the final read in a lane needs no savepoint and rolls back via laneAborted on error.
function laneBoot(tx: Tx, id: string, at: string, publish: OnSection) {
	async function attempt<T>(
		section: string,
		read: SectionRead<T>,
		keepOpen = true,
	): Promise<T | undefined> {
		if (keepOpen) await sql`savepoint boot_section`.execute(tx);
		try {
			return await read(tx, id, at);
		} catch (error) {
			if (error instanceof SaveRefusal) throw error;
			console.warn("Home section unavailable", {
				section,
				failure: failureKind(error),
			});
			if (!keepOpen) throw laneAborted;
			await sql`rollback to savepoint boot_section`.execute(tx);
		}
	}

	return {
		attempt,
		// A failed read is left out, so the App asks its own route for it.
		async put<T>(path: string, read: SectionRead<T>, keepOpen = true) {
			const result = await attempt(path, read, keepOpen);
			if (result != null && !(result instanceof Refusal))
				publish(`/api/engine/${path}`, result);
			return result;
		},
	};
}

async function streamBoot(
	signal: AbortSignal,
	run: (onSection: OnSection) => Promise<Reads>,
): Promise<ReadableStream<Uint8Array>> {
	const firstSection = Promise.withResolvers<void>();
	const encoder = new TextEncoder();
	let output: ReadableStreamDefaultController<Uint8Array> | undefined;
	const stop = () => {
		output = undefined;
		signal.removeEventListener("abort", close);
	};
	const close = () => {
		output?.close();
		stop();
	};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			output = controller;
		},
		cancel: stop,
	});
	if (signal.aborted) close();
	else signal.addEventListener("abort", close);

	const done = run((path, body) => {
		if (!output) return;
		output.enqueue(encoder.encode(`${JSON.stringify({ path, body })}\n`));
		firstSection.resolve();
	});
	void done.then(close, (error: unknown) => {
		output?.error(error);
		stop();
	});
	await Promise.race([firstSection.promise, done]);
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
	const handled = "doc/handled?view=updates&deal_facts=1&deal_contacts=1";
	const inbox = "home-inbox.v6";

	const ownerHead = Promise.withResolvers<OwnerHead | undefined>();
	const snapshotReady = Promise.withResolvers<SnapshotBundle | undefined>();
	const needOwner = async () => {
		const ready = await ownerHead.promise;
		if (!ready) throw new Error("Owner reads unavailable");
		return ready;
	};

	const lanes: Lane[] = [
		[
			"job",
			async ({ attempt, put }) => {
				const doc = readOnly
					? undefined
					: await attempt("doc_attention", actionableDocAttention);
				const ranked = await attempt("doc_ranked_owner", (tx) =>
					readRankedOwnerReads(tx, at, true),
				);
				ownerHead.resolve(
					ranked && (readOnly || doc) ? { doc, ranked } : undefined,
				);
				await put("doc/work/ready", (tx) =>
					listReadyDocWork(tx, { includeWeekly: true }),
				);
				await put("doc/work", (tx) => listWork(tx, true));
				await put("doc/work/pause-offers", docWorkPauseOffers, false);
			},
			() => ownerHead.resolve(undefined),
		],
		[
			"read",
			async ({ attempt, put }) => {
				const snapshot = await attempt("home_snapshot", readSnapshotBundle);
				snapshotReady.resolve(snapshot);
				await put("deals/home-context", readHomeDeals);
				await put(
					`home/inbox?view=dashboard&contract=${inbox}`,
					async (db, id) => {
						const { doc, ranked } = await needOwner();
						return readHomeInbox(db, id, inbox, at, {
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
			},
			() => snapshotReady.resolve(undefined),
		],
		[
			"read",
			async ({ put }) => {
				await put("calendar/critical-dates", readNextCalendarDates);
				await put("home/partner-activity", readHomePartnerActivity);
				await put("leads/call-list", (db, id, at) =>
					readNextLeadCallList(db, partner, id, at),
				);
				await put(
					"doc/work/ranked",
					async (db, id) => {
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
			},
		],
		[
			"read",
			async ({ put }) => {
				const today = await put("home/today", (db, id) =>
					readHomeToday(db, id, "all", at),
				);
				if (today && !(today instanceof Refusal)) {
					const day = today.meetings.agenda_date;
					const range = { from: day, to: day };
					await put(
						`calendar/meetings?${new URLSearchParams(range)}`,
						(db, id) => readCalendarMeetings(db, id, range, at),
					);
				}
				await put("home/held-steps", readHeldSteps);
				await put(
					"lead-management/outreach/daily-batch",
					(db, id) => readDailyOutreach(db, id),
					false,
				);
			},
		],
		[
			"job",
			async ({ attempt, put }) => {
				await put("doc/deal-decisions", readHomeDealDecisions);
				await put("home/first-time-senders", readFirstTimeSenders);
				const [today, week] =
					(await attempt(
						handled,
						(tx) =>
							handledDays(
								tx,
								undefined,
								[handledToday, handledWeek],
								true,
								!readOnly,
								allRecordActs,
							),
						false,
					)) ?? [];
				const shown = today && (await put(handled, today.read, false));
				if (week && shown && !shown.items.length && !shown.home_notes?.length)
					await put(`${handled}&days=7`, week.read, false);
			},
		],
		[
			readOnly ? "job" : "save",
			async ({ put }) => {
				await put(
					"doc/watches?view=decisions",
					async (tx) => ({
						items: await readWatches(tx, at, false, true, readOnly),
						choices: [],
					}),
					false,
				);
			},
		],
	];

	const run = async (onSection?: OnSection): Promise<Reads> => {
		const merged: Reads = {};
		const queue = lanes.values();
		let failure: unknown;
		await Promise.all(
			Array.from({ length: MAX_BOOT_CONCURRENCY }, async () => {
				for (const [mode, read, settle] of queue) {
					if (failure !== undefined) return;
					const reads: Reads = {};
					async function readLane(tx: Tx, id: string | null | undefined) {
						if (!id)
							throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
						await read(
							laneBoot(tx, id, at, (path, body) => {
								reads[path] = body;
								if (failure === undefined) onSection?.(path, body);
							}),
						);
					}
					try {
						if (mode === "read")
							await nextPartnerRead(reader, partner, readLane);
						else
							await nextTransaction(writer, mode, async (tx) =>
								readLane(tx, await stampNextSave(tx, stamp)),
							);
					} catch (error) {
						if (error !== laneAborted) {
							failure ??= error;
							return;
						}
					} finally {
						settle?.();
					}
					Object.assign(merged, reads);
				}
			}),
		);
		if (failure !== undefined) throw failure;
		return merged;
	};

	try {
		const ndjson = "application/x-ndjson";
		if (c.req.header("accept")?.includes(ndjson)) {
			return c.body(await streamBoot(c.req.raw.signal, run), 200, {
				"Content-Type": `${ndjson}; charset=utf-8`,
				"X-Content-Type-Options": "nosniff",
			});
		}
		return c.json(await run());
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
});
