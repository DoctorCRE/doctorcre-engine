import { Hono } from "hono";
import type { Transaction } from "kysely";
import { Refusal, refuse } from "./answer.ts";
import { actionableDocAttention } from "./attention-sweeps.ts";
import { readCalendarMeetings } from "./calendar/range.ts";
import { readNextCalendarDates } from "./deals/calendar.ts";
import { readHomeDeals } from "./deals/next-read.ts";
import { handled } from "./doc-handled.ts";
import { docWorkPauseOffers } from "./doc-preference-learning.ts";
import { listWork } from "./doc-work.ts";
import { listReadyDocWork } from "./doc-work-decisions.ts";
import { readRankedDesk, readRankedOwnerReads } from "./doc-work-routes.ts";
import { readHeldSteps } from "./held-steps.ts";
import {
	actingOwner,
	readHomeInbox,
	readSnapshotBundle,
} from "./home-inbox.ts";
import { readHomeDealDecisions } from "./home-inbox-review.ts";
import { isolate, readHomeToday } from "./home-today.ts";
import { readDailyOutreach } from "./lead-management/daily-outreach.ts";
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
type OwnerHead = {
	doc: Awaited<ReturnType<typeof actionableDocAttention>> | undefined;
	ranked: Awaited<ReturnType<typeof readRankedOwnerReads>>;
};

// A failed read is left out, so the App asks its own route for it.
async function put<T>(
	reads: Reads,
	tx: Tx,
	path: string,
	read: () => Promise<T>,
) {
	const result = await isolate(tx, read, undefined, path);
	if (result != null && !(result instanceof Refusal)) reads[path] = result;
	return result;
}

async function readOwner(
	tx: Tx,
	at: string,
	readOnly: boolean,
	head: (value: OwnerHead | undefined) => void,
) {
	const reads: Reads = {};
	const owner = await actingOwner(tx);
	const doc = readOnly
		? undefined
		: await isolate(tx, () => actionableDocAttention(tx, owner, at), undefined);
	const ranked = await isolate(
		tx,
		() => readRankedOwnerReads(tx, at, true),
		undefined,
	);
	head(ranked && (readOnly || doc) ? { doc, ranked } : undefined);
	await put(reads, tx, "/api/engine/doc/work/ready", () =>
		listReadyDocWork(tx, { includeWeekly: true }),
	);
	await put(reads, tx, "/api/engine/doc/work", () => listWork(tx, true));
	await put(reads, tx, "/api/engine/doc/work/pause-offers", () =>
		docWorkPauseOffers(tx),
	);
	await put(reads, tx, "/api/engine/doc/deal-decisions", () =>
		readHomeDealDecisions(tx, owner, at),
	);
	await put(reads, tx, "/api/engine/doc/handled?view=updates", () =>
		handled(tx, undefined, true, !readOnly),
	);
	return reads;
}

async function readPartner(
	db: Tx,
	id: string,
	partner: string,
	at: string,
	head: Promise<OwnerHead | undefined>,
	deals: boolean,
) {
	const reads: Reads = {};
	const owner = async () => {
		const ready = await head;
		if (!ready) throw new Error("Owner reads unavailable");
		return ready;
	};
	const snapshot = await isolate(
		db,
		() => readSnapshotBundle(db, id, at),
		undefined,
	);
	await put(
		reads,
		db,
		"/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6",
		async () => {
			const { doc, ranked } = await owner();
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
	);
	await put(reads, db, "/api/engine/doc/work/ranked", async () => {
		const { ranked } = await owner();
		return readRankedDesk(
			db,
			id,
			partner,
			at,
			Promise.resolve(ranked),
			true,
			snapshot,
		);
	});
	const today = await put(reads, db, "/api/engine/home/today", () =>
		readHomeToday(db, id, "all", at),
	);
	if (today && !(today instanceof Refusal)) {
		const day = today.meetings.agenda_date;
		await put(
			reads,
			db,
			`/api/engine/calendar/meetings?${new URLSearchParams({ from: day, to: day })}`,
			() => readCalendarMeetings(db, id, { from: day, to: day }, at),
		);
	}
	await put(reads, db, "/api/engine/home/held-steps", () => readHeldSteps(db));
	if (deals)
		await put(reads, db, "/api/engine/calendar/critical-dates", () =>
			readNextCalendarDates(db, id, at),
		);
	await put(reads, db, "/api/engine/deals/home-context", () =>
		readHomeDeals(db),
	);
	await put(reads, db, "/api/engine/lead-management/outreach/daily-batch", () =>
		readDailyOutreach(db, id),
	);
	return reads;
}

export const homeBoot = new Hono<
	NextSaveEnv &
		DatabaseEnv & {
			Variables: Partial<PartnerSessionEnv["Variables"]>;
			Bindings: { HOME_INBOX_READ_SCHEMA?: string; DEALS_READ_SCHEMA?: string };
		}
>().get("/home/boot", async (c) => {
	if (c.env.HOME_INBOX_READ_SCHEMA !== "next") return c.notFound();
	c.header("Cache-Control", "private, no-store");
	const writer = c.env.DATABASE_WRITER?.connectionString;
	const reader = c.env.DATABASE?.connectionString;
	if (!writer || !reader)
		return refuse(c, new Refusal(503, "database_unavailable"));
	const partner = c.get("partner").slug;
	const readOnly = c.get("partnerSession")?.readOnly === true;
	const at = new Date().toISOString();
	const head = Promise.withResolvers<OwnerHead | undefined>();
	try {
		// Home's first reads share one owner-session transaction and one partner transaction.
		const [ownerReads, partnerReads] = await Promise.all([
			nextTransaction(writer, "job", async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return readOwner(tx, at, readOnly, head.resolve);
			}).finally(() => head.resolve(undefined)),
			nextPartnerRead(reader, partner, (db, id) => {
				if (!id)
					throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
				return readPartner(
					db,
					id,
					partner,
					at,
					head.promise,
					c.env.DEALS_READ_SCHEMA === "next",
				);
			}),
		]);
		return c.json({ ...partnerReads, ...ownerReads });
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	}
});
