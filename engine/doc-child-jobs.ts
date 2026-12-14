import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import { z } from "zod";
import { DOC_CHILD_JOB_STATES, type DocChildJob } from "../shared/doc.ts";
import { Refusal } from "./answer.ts";
import type {
	childAnswer,
	childBatch,
	childOutcome,
} from "./doc-child-protocol.ts";
import type { DocChoice, DocChoices } from "./doc-models.ts";
import { readDocClaimPreferences } from "./doc-preferences.ts";
import { readDocRecord, readDocRecordPick } from "./doc-reads.ts";
import { saveDocSkillUpdate } from "./doc-skill-updates.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import { leadsHeldByPartner } from "./lead-management/campaigns.ts";
import { readOutreachResearch } from "./lead-management/doc-tool.ts";
import {
	recordDocClaim,
	recordDocTurnChange,
	recordDocWorkReady,
} from "./live/doc-notices.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { searchableLead } from "./search/records.ts";

type Tx = Transaction<DB>;
type Job = Selectable<DB["doc_child_job"]>;
type Owner = string | RawBuilder<string>;
const clarification = z.object({
	question: z.string(),
	answer: z.string().optional(),
});
const childState = z.enum(DOC_CHILD_JOB_STATES);
const notFound = () => new SaveRefusal(new Refusal(404, "not_found"));
const conflict = () => new SaveRefusal(new Refusal(409, "version_conflict"));
const keyReuse = () => new SaveRefusal(new Refusal(409, "key_reuse"));
export const docChildStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_child_job') is not null as installed
`;
const eligibleLead = sql<boolean>`exists (
	select from party_role r where r.party_id = doc_child_job.lead_id and ${searchableLead}
)`;

function view(job: Job): DocChildJob {
	const exchange = clarification.safeParse(job.clarification).data;
	return {
		id: job.id,
		conversation_id: job.conversation_id,
		parent_turn_id: job.parent_turn_id,
		lead_id: job.lead_id,
		queue_position: job.queue_position,
		prompt: job.prompt,
		state: childState.parse(job.state),
		retry_of: job.retry_of,
		question:
			job.state === "needs_answer" && job.claim_id && exchange
				? { id: job.claim_id, text: exchange.question }
				: null,
		result:
			job.result_href && job.result_text
				? { href: job.result_href, text: job.result_text }
				: null,
	};
}

async function lockChildren(tx: Tx, owner: Owner) {
	await sql`select pg_advisory_xact_lock(hashtextextended('doc children ' || ${owner}::uuid::text, 0))`.execute(
		tx,
	);
}

const expiredChildren = (owner: Owner) => sql<boolean>`
	owner_user_id = ${owner} and state = 'working' and claim_until <= clock_timestamp()
`;

async function expireChildren(tx: Tx, owner: Owner) {
	const expired = await tx
		.updateTable("doc_child_job")
		.where(expiredChildren(owner))
		.set({
			state: "failed",
			claim_until: null,
			queue_slot: null,
			working_slot: null,
		})
		.returning("parent_turn_id")
		.execute();
	for (const { parent_turn_id } of expired)
		recordDocTurnChange(tx, parent_turn_id);
}

export async function expireDocChildren(tx: Tx, owner: Owner) {
	const expired = await tx
		.selectFrom("doc_child_job")
		.select("id")
		.where(expiredChildren(owner))
		.limit(1)
		.executeTakeFirst();
	if (!expired) return;
	await lockChildren(tx, owner);
	await expireChildren(tx, owner);
}

const jobsFor = (tx: Tx, owner: Owner) =>
	tx.selectFrom("doc_child_job").selectAll().where("owner_user_id", "=", owner);

const changeJob = (tx: Tx, owner: Owner, id: string) =>
	tx
		.updateTable("doc_child_job")
		.where("owner_user_id", "=", owner)
		.where("id", "=", id);

export async function listChildJobs(tx: Tx, conversation: string) {
	const {
		rows: [storage],
	} = await docChildStorage.execute(tx);
	if (!storage?.installed) return [];
	await expireDocChildren(tx, ACTING_USER);
	const rows = await jobsFor(tx, ACTING_USER)
		.where("conversation_id", "=", conversation)
		.where(eligibleLead)
		.orderBy("queue_position")
		.execute();
	return rows.map(view);
}

async function ownedChild(tx: Tx, id: string) {
	const job = await jobsFor(tx, ACTING_USER)
		.where("id", "=", id)
		.where(eligibleLead)
		.executeTakeFirst();
	if (!job) throw notFound();
	return job;
}

export async function readChildJob(tx: Tx, id: string) {
	await expireDocChildren(tx, ACTING_USER);
	return view(await ownedChild(tx, id));
}

type Enqueue = z.infer<typeof childBatch>["jobs"][number];

async function enqueue(
	tx: Tx,
	parent: { conversation_id: string; parent_turn_id: string },
	requests: Enqueue[],
	retry?: Job,
) {
	const existing = await jobsFor(tx, ACTING_USER)
		.where(
			"idempotency_key",
			"in",
			requests.map(({ idempotency_key }) => idempotency_key),
		)
		.execute();
	const byKey = new Map(existing.map((job) => [job.idempotency_key, job]));
	const held = await leadsHeldByPartner(
		tx,
		ACTING_USER,
		requests.flatMap(({ idempotency_key, lead_id }) =>
			byKey.has(idempotency_key) ? [] : [lead_id],
		),
	);
	if (held.length)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				reason: "held_by_partner",
				lead_ids: held,
			}),
		);
	const slots = new Set(
		(
			await tx
				.selectFrom("doc_child_job")
				.select("queue_slot")
				.where("owner_user_id", "=", ACTING_USER)
				.where("queue_slot", "is not", null)
				.execute()
		).map((row) => row.queue_slot),
	);
	const position = await tx
		.selectFrom("doc_child_job")
		.select((eb) => eb.fn.max("queue_position").as("last"))
		.where("owner_user_id", "=", ACTING_USER)
		.where("conversation_id", "=", parent.conversation_id)
		.executeTakeFirstOrThrow();
	let nextPosition = position.last ?? 0;
	const queued = [];
	for (const request of requests) {
		if (!(await readDocRecordPick(tx, { kind: "lead", id: request.lead_id })))
			throw notFound();
		const saved = byKey.get(request.idempotency_key);
		if (saved) {
			if (
				saved.parent_turn_id !== parent.parent_turn_id ||
				saved.lead_id !== request.lead_id ||
				saved.prompt !== request.prompt ||
				saved.retry_of !== (retry?.id ?? null)
			)
				throw keyReuse();
			queued.push(view(saved));
			continue;
		}
		if (
			retry &&
			(await jobsFor(tx, ACTING_USER)
				.where("retry_of", "=", retry.id)
				.executeTakeFirst())
		)
			throw conflict();
		const slot = [1, 2, 3, 4, 5].find((candidate) => !slots.has(candidate));
		if (slot === undefined)
			throw new SaveRefusal(
				new Refusal(409, "version_conflict", {
					reason: "child_queue_full",
					capacity: 5,
				}),
			);
		slots.add(slot);
		const job = await tx
			.insertInto("doc_child_job")
			.values({
				...parent,
				...request,
				owner_user_id: ACTING_USER,
				queue_position: ++nextPosition,
				queue_slot: slot,
				...(retry && {
					retry_of: retry.id,
					clarification: retry.clarification,
				}),
			})
			.returningAll()
			.executeTakeFirstOrThrow();
		recordDocTurnChange(tx, job.parent_turn_id);
		recordDocWorkReady(tx, job.id);
		byKey.set(request.idempotency_key, job);
		queued.push(view(job));
	}
	return queued;
}

export async function addChildJobs(
	tx: Tx,
	conversation_id: string,
	parent_turn_id: string,
	{ jobs }: z.infer<typeof childBatch>,
) {
	await lockChildren(tx, ACTING_USER);
	const parent = await tx
		.selectFrom("doc_turn")
		.select("id")
		.where("owner_user_id", "=", ACTING_USER)
		.where("conversation_id", "=", conversation_id)
		.where("id", "=", parent_turn_id)
		.executeTakeFirst();
	if (!parent) throw notFound();
	await expireChildren(tx, ACTING_USER);
	return {
		child_jobs: await enqueue(tx, { conversation_id, parent_turn_id }, jobs),
	};
}

type ChildChange =
	| { kind: "cancel" }
	| ({ kind: "answer" } & z.infer<typeof childAnswer>)
	| ({ kind: "retry" } & z.infer<
			typeof import("./doc-child-protocol.ts").childRetry
	  >);

export async function changeChildJob(tx: Tx, id: string, action: ChildChange) {
	await lockChildren(tx, ACTING_USER);
	await expireChildren(tx, ACTING_USER);
	const job = await ownedChild(tx, id);
	const update = changeJob(tx, ACTING_USER, id);
	switch (action.kind) {
		case "cancel": {
			if (job.state === "cancelled") return view(job);
			if (job.queue_slot === null) throw conflict();
			const cancelled = await update
				.set({
					state: "cancelled",
					queue_slot: null,
					working_slot: null,
					claim_id: null,
					claim_until: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			recordDocTurnChange(tx, cancelled.parent_turn_id);
			return view(cancelled);
		}
		case "answer": {
			const exchange = clarification.safeParse(job.clarification).data;
			if (
				job.state !== "needs_answer" ||
				job.claim_id !== action.question_id ||
				!exchange
			)
				throw conflict();
			const queued = await update
				.set({
					state: "queued",
					claim_id: null,
					clarification: {
						question: exchange.question,
						answer: action.answer,
					},
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			recordDocTurnChange(tx, queued.parent_turn_id);
			recordDocWorkReady(tx, queued.id);
			return view(queued);
		}
		case "retry": {
			if (job.state !== "failed") throw conflict();
			const { parent_turn_id, conversation_id, lead_id, prompt } = job;
			const [child] = await enqueue(
				tx,
				{ parent_turn_id, conversation_id },
				[{ idempotency_key: action.idempotency_key, lead_id, prompt }],
				job,
			);
			return child;
		}
	}
}

export async function claimChildJob(
	tx: Tx,
	owner: string,
	reader: string,
	model?: { choice: DocChoices; run_with: DocChoice },
) {
	await lockChildren(tx, owner);
	await expireChildren(tx, owner);
	const active = await tx
		.selectFrom("doc_child_job")
		.select("working_slot")
		.where("owner_user_id", "=", owner)
		.where("state", "=", "working")
		.execute();
	const working_slot = [1, 2].find(
		(slot) => !active.some((job) => job.working_slot === slot),
	);
	if (working_slot === undefined) return null;

	const queued = await jobsFor(tx, owner)
		.where("state", "=", "queued")
		.orderBy("created_at")
		.orderBy("conversation_id")
		.orderBy("queue_position")
		.execute();
	if (!queued.length) return null;
	const partner = await tx
		.selectFrom("app_user")
		.select("slug")
		.where("id", "=", owner)
		.executeTakeFirstOrThrow();
	for (const job of queued) {
		const read = await nextTransaction(reader, "read", async (db) => {
			await setNextReadViewer(db, owner);
			const source = await readDocRecordPick(db, {
				kind: "lead",
				id: job.lead_id,
			});
			const facts =
				source &&
				(await readDocRecord(db, source, partner.slug, "lead_outreach"));
			const research = facts && (await readOutreachResearch(db, job.lead_id));
			return research ? { lead: { source, ...facts }, research } : null;
		});
		const claim_id = crypto.randomUUID();
		const update = changeJob(tx, owner, job.id);
		if (!read) {
			const failed = await update
				.set({ state: "failed", queue_slot: null, claim_id })
				.executeTakeFirst();
			if (failed.numUpdatedRows) recordDocTurnChange(tx, job.parent_turn_id);
			continue;
		}
		const { claim_until } = await update
			.set({
				state: "working",
				working_slot,
				claim_id,
				claim_until: sql`clock_timestamp() + interval '60 seconds'`,
			})
			.returning(sql<string>`to_jsonb(claim_until) #>> '{}'`.as("claim_until"))
			.executeTakeFirstOrThrow();
		recordDocTurnChange(tx, job.parent_turn_id);
		recordDocClaim(tx, "child", job.id, claim_until);
		const exchange = clarification.safeParse(job.clarification).data;
		return {
			kind: "lead_child" as const,
			claim_id,
			claim_until,
			job: { id: job.id, lead_id: job.lead_id, prompt: job.prompt },
			lead: read.lead,
			outreach_research: read.research,
			clarification: exchange?.answer
				? { question: exchange.question, answer: exchange.answer }
				: null,
			preference_details: await readDocClaimPreferences(tx),
			...(
				await claimGuidance(tx, {
					kind: "lead",
					id: job.lead_id,
					skill: "lead_outreach",
				})
			).packet,
			...model,
		};
	}
	return null;
}

export async function finishChildJob(
	tx: Tx,
	owner: string,
	claim: string,
	outcome: z.infer<typeof childOutcome>,
) {
	await lockChildren(tx, owner);
	const job = await jobsFor(tx, owner)
		.where("claim_id", "=", claim)
		.executeTakeFirst();
	if (!job) return 404;
	if (job.state !== "working") {
		if (job.state !== outcome.kind) return 404;
		if (outcome.kind === "ready" && job.result_text !== outcome.text)
			return 409;
		if (
			outcome.kind === "needs_answer" &&
			clarification.safeParse(job.clarification).data?.question !== outcome.text
		)
			return 409;
		return 204;
	}
	const authorized = await readDocRecordPick(tx, {
		kind: "lead",
		id: job.lead_id,
	});
	const changed = await changeJob(tx, owner, job.id)
		.where("claim_until", ">", sql<string>`clock_timestamp()`)
		.set({
			state: authorized ? outcome.kind : "failed",
			claim_until: null,
			working_slot: null,
			queue_slot:
				authorized && outcome.kind === "needs_answer" ? job.queue_slot : null,
			...(authorized &&
				outcome.kind === "ready" && { result_text: outcome.text }),
			...(authorized &&
				outcome.kind === "needs_answer" && {
					clarification: { question: outcome.text },
				}),
		})
		.returning("id")
		.executeTakeFirst();
	if (!changed) return 404;
	recordDocTurnChange(tx, job.parent_turn_id);
	if (!authorized) return 404;
	if (outcome.kind !== "failed")
		await saveDocSkillUpdate(
			tx,
			outcome.kind === "needs_answer"
				? "doc_skill_question"
				: "doc_skill_result",
			{ child_id: job.id, owner },
		);
	return 204;
}
