import { type Context, Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import {
	docWorkApproveRequest,
	docWorkRejectRequest,
	docWorkRetryRequest,
	docWorkWeeklyMediaType,
} from "../shared/doc-work.ts";
import { Refusal, refuse } from "./answer.ts";
import {
	docWorkApproveVerb,
	docWorkPauseOffers,
} from "./doc-preference-learning.ts";
import { type ReadyWorkRow, readRankedHome, readyWorkSql } from "./doc-rank.ts";
import { acceptsWeeklyDocWork } from "./doc-work.ts";
import {
	approveDocWork,
	listReadyDocWork,
	markLetterSent,
	type PendingLetter,
	pendingLettersSql,
	rejectDocWork,
} from "./doc-work-decisions.ts";
import {
	clearedHomeNoteObjectives,
	type HomeNoteAttempt,
	homeNoteAttemptsSql,
} from "./home-doc-notes.ts";
import { approvedReplyWorkSql } from "./home-inbox-review.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { markSentVerb } from "./opportunities/doc-weekly.ts";
import { SaveRefusal } from "./save.ts";
import { getServerTimingStore } from "./server-timing.ts";

function emitFallbackTiming(c: Context<NextSaveEnv>, startedAt?: number) {
	if (startedAt === undefined) return;
	const elapsed = performance.now() - startedAt;
	c.header(
		"Server-Timing",
		`db;dur=${Math.round(Math.max(0, elapsed) * 10) / 10}`,
	);
}

async function readWork<T>(
	c: Context<NextSaveEnv>,
	read: Parameters<typeof nextTransaction<T>>[2],
	contentType?: string,
) {
	c.header("Cache-Control", "private, no-store");
	c.header("Vary", "Accept");
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	const fallbackStart = !getServerTimingStore() ? performance.now() : undefined;
	let result: T;
	try {
		result = await nextTransaction(connection, "job", async (tx) => {
			await stampNextSave(tx, c.get("stamp"));
			return read(tx);
		});
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	} finally {
		emitFallbackTiming(c, fallbackStart);
	}
	return c.json(
		result,
		200,
		contentType ? { "Content-Type": contentType } : undefined,
	);
}

async function readRankedOwnerBundle(
	writer: string,
	stamp: NextSaveEnv["Variables"]["stamp"],
	at: string,
	includeWeekly: boolean,
) {
	return nextTransaction(writer, "job", async (ownerDb) => {
		await stampNextSave(ownerDb, stamp);
		const {
			rows: [bundle],
		} = await sql<{
			attempts: HomeNoteAttempt[];
			approved_work: string[];
			ready_work: ReadyWorkRow[];
			pending_letters: PendingLetter[];
		}>`
			select
				coalesce((select jsonb_agg(to_jsonb(a)) from (${homeNoteAttemptsSql(at)}) a), '[]'::jsonb) as attempts,
				coalesce((select array_agg(id) from (${approvedReplyWorkSql(ACTING_USER)}) w), '{}'::uuid[]) as approved_work,
				coalesce((select jsonb_agg(to_jsonb(r)) from (${readyWorkSql(ACTING_USER, includeWeekly)}) r), '[]'::jsonb) as ready_work,
				coalesce((select jsonb_agg(to_jsonb(l)) from (${pendingLettersSql()}) l), '[]'::jsonb) as pending_letters
		`.execute(ownerDb);
		const cleared = await clearedHomeNoteObjectives(
			ownerDb,
			bundle?.attempts ?? [],
			at,
		);
		return {
			cleared,
			approvedWork: bundle?.approved_work ?? [],
			readyWork: bundle?.ready_work ?? [],
			pendingLetters: bundle?.pending_letters ?? [],
		};
	});
}

const workId = z.uuid().toLowerCase();

export const docWorkDecisionRoutes = new Hono<NextSaveEnv>()
	.get("/work/ranked", async (c) => {
		const includeWeekly = acceptsWeeklyDocWork(c.req.header("Accept"));
		c.header("Cache-Control", "private, no-store");
		c.header("Vary", "Accept");
		const writer = c.env.DATABASE_WRITER?.connectionString;
		const reader = c.env.DATABASE?.connectionString;
		const partner = c.get("stamp").user;
		if (!writer || !reader)
			return refuse(c, new Refusal(503, "database_unavailable"));
		if (!partner) return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const fallbackStart = !getServerTimingStore()
			? performance.now()
			: undefined;
		let home: Awaited<ReturnType<typeof readRankedHome>>;
		try {
			const at = new Date().toISOString();
			// Run owner-RLS Doc queries concurrently with the partner-reader snapshot.
			const ownerPromise = readRankedOwnerBundle(
				writer,
				c.get("stamp"),
				at,
				includeWeekly,
			);
			const [ownerData, ranked] = await Promise.all([
				ownerPromise,
				nextPartnerRead(reader, partner, async (db, id) => {
					if (!id)
						throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
					const rankedHome = await readRankedHome(
						db,
						id,
						partner,
						at,
						() => ownerPromise.then((owner) => owner.cleared),
						db,
						{
							includeWeekly,
							approvedWork: () =>
								ownerPromise.then((owner) => owner.approvedWork),
							readyWork: () => ownerPromise.then((owner) => owner.readyWork),
							releaseSavepoints: false,
						},
					);
					return { id, home: rankedHome };
				}),
			]);
			home = ranked.home;
			for (const letter of ownerData.pendingLetters) {
				home.items.push({
					kind: "doc_work",
					record: {
						ref: { kind: "attention_item", id: letter.id },
						label: letter.title,
						href: "/",
					},
					rank_reason: "Approved. Mark sent after mailing.",
					ball_user_id: ranked.id,
					ball_display_name: null,
					tier: null,
					due_on: null,
					days_late: null,
				});
			}
		} catch (error) {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		} finally {
			emitFallbackTiming(c, fallbackStart);
		}
		return c.json(
			home,
			200,
			includeWeekly ? { "Content-Type": docWorkWeeklyMediaType } : undefined,
		);
	})
	.get("/work/ready", (c) => {
		const includeWeekly = acceptsWeeklyDocWork(c.req.header("Accept"));
		return readWork(
			c,
			(tx) => listReadyDocWork(tx, { includeWeekly }),
			includeWeekly ? docWorkWeeklyMediaType : undefined,
		);
	})
	.get("/work/pause-offers", (c) => readWork(c, docWorkPauseOffers))
	.post("/work/:id/approve", (c) =>
		answerNextSave(
			c,
			docWorkApproveVerb,
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkApproveRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			approveDocWork,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post("/work/:id/mark-sent", (c) =>
		answerNextSave(
			c,
			markSentVerb,
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkRetryRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			markLetterSent,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	)
	.post("/work/:id/reject", (c) =>
		answerNextSave(
			c,
			"doc-work-reject",
			(body) => {
				const id = workId.safeParse(c.req.param("id"));
				if (!id.success) return new Refusal(404, "not_found");
				const request = docWorkRejectRequest.safeParse(body);
				return request.success
					? { ...request.data, id: id.data }
					: new Refusal(400, "invalid_field_value");
			},
			rejectDocWork,
			200,
			undefined,
			{ partnerReceipt: true },
		),
	);
