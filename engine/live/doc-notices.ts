import { sql, type Transaction } from "kysely";
import { failureKind } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import type { NoticeInput } from "./core.ts";
import type { LiveChannelBinding } from "./session.ts";
import {
	backupGraceMinutes,
	minuteMs,
	requestTimers,
	type WorkTimer,
} from "./timers.ts";

type Tx = Transaction<DB>;
type Change = { id: string; topic: "doc_turn" | "doc_work" };

type Timer =
	| Omit<Extract<WorkTimer, { kind: "backup" }>, "userId" | "dueAt">
	| Omit<Extract<WorkTimer, { kind: "claim_expiry" }>, "userId">;
type TransactionChanges = {
	notices: Map<string, Change>;
	timers: Timer[];
};
const changesByTransaction = new WeakMap<Tx, TransactionChanges>();

export function collectingDocNotices(tx: Tx) {
	return changesByTransaction.has(tx);
}

export function recordDocTurnChange(tx: Tx, id: string, state?: string) {
	const changes = changesByTransaction.get(tx);
	changes?.notices.set(`doc_turn:${id}`, { topic: "doc_turn", id });
	if (state === "queued") recordDocWorkReady(tx, id, "turn");
	else if (state !== undefined) changes?.notices.delete(`doc_work:${id}`);
}

export function recordDocWorkReady(
	tx: Tx,
	id: string,
	queue?: "turn" | "mail",
) {
	const changes = changesByTransaction.get(tx);
	if (!changes) return;
	changes.notices.set(`doc_work:${id}`, { topic: "doc_work", id });
	if (queue) changes.timers.push({ kind: "backup", queue, workId: id });
}

export function recordDocClaim(
	tx: Tx,
	queue: "turn" | "mail" | "child",
	workId: string,
	until: string,
) {
	const dueAt = Date.parse(until) + Number(/\.\d{3}\d*[1-9]/.test(until));
	changesByTransaction
		.get(tx)
		?.timers.push({ kind: "claim_expiry", queue, workId, dueAt });
}

async function scheduleDocTimers(
	tx: Tx,
	binding: LiveChannelBinding,
	userId: string,
	timers: Timer[],
	now: number,
) {
	const turns = timers.flatMap((timer) =>
		timer.kind === "backup" && timer.queue === "turn" ? [timer.workId] : [],
	);
	const queued = new Map(
		turns.length
			? (
					await sql<{ id: string; queuedAt: number }>`
				select id, ceil(extract(epoch from coalesce(requeued_at, created_at)) * 1000)::float8 as "queuedAt"
				from doc_turn where id = any(${turns}::uuid[]) and state = 'queued'
			`.execute(tx)
				).rows.map(({ id, queuedAt }) => [id, queuedAt])
			: [],
	);
	const requests = timers.flatMap<WorkTimer>((timer) => {
		if (timer.kind === "claim_expiry") return [{ ...timer, userId }];
		const queuedAt = timer.queue === "turn" ? queued.get(timer.workId) : now;
		if (queuedAt === undefined) return [];
		return [
			{ ...timer, userId, dueAt: queuedAt + backupGraceMinutes * minuteMs },
		];
	});
	if (requests.length) await requestTimers(binding, requests);
}

export class DocNotices {
	readonly #binding: LiveChannelBinding | undefined;
	#notices: NoticeInput[] = [];

	constructor(binding: LiveChannelBinding | undefined) {
		this.#binding = binding;
	}

	watch<Args extends unknown[], T>(
		save: (tx: Tx, ...args: Args) => Promise<T>,
	) {
		return async (tx: Tx, ...args: Args) => {
			if (!this.#binding) return save(tx, ...args);
			const changes: TransactionChanges = { notices: new Map(), timers: [] };
			changesByTransaction.set(tx, changes);
			const result = await save(tx, ...args).finally(() =>
				changesByTransaction.delete(tx),
			);
			this.#notices = [];
			if (changes.notices.size || changes.timers.length) {
				const {
					rows: [owner],
				} = await sql<{ id: string | null; now: number }>`
					select ${ACTING_USER} as id, ceil(extract(epoch from transaction_timestamp()) * 1000)::float8 as now
				`.execute(tx);
				if (owner?.id) {
					const userId = owner.id;
					await scheduleDocTimers(
						tx,
						this.#binding,
						userId,
						changes.timers,
						owner.now,
					);
					this.#notices = Array.from(
						changes.notices.values(),
						({ id, topic }) => ({
							id,
							topic,
							version: null,
							audience: {
								kind: topic === "doc_turn" ? "user_tabs" : "user_mac",
								userId,
							},
						}),
					);
				}
			}
			return result;
		};
	}

	async afterCommit<T>(commit: Promise<T>) {
		const result = await commit;
		await this.publish();
		return result;
	}

	async publish() {
		const binding = this.#binding;
		if (!binding || !this.#notices.length) return;
		const body = JSON.stringify({ notices: this.#notices });
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await binding.getByName("partners").fetch(
					new Request("https://live-channel.internal/publish", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body,
					}),
				);
				if (!response.ok) throw new Error("Live publish refused");
				return;
			} catch (error) {
				if (attempt < 2) continue;
				console.warn("live_publish_failed", failureKind(error));
				return;
			}
		}
	}
}
