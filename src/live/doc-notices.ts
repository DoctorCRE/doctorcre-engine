import { sql, type Transaction } from "kysely";
import { failureKind } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import type { NoticeInput } from "./core.ts";
import type { LiveChannelBinding } from "./session.ts";

type Tx = Transaction<DB>;
type Change = { id: string; topic: "doc_turn" | "doc_work" };

const changesByTransaction = new WeakMap<Tx, Map<string, Change>>();

export function collectingDocNotices(tx: Tx) {
	return changesByTransaction.has(tx);
}

export function recordDocTurnChange(tx: Tx, id: string, state?: string) {
	const changes = changesByTransaction.get(tx);
	changes?.set(`doc_turn:${id}`, { topic: "doc_turn", id });
	if (state === "queued") recordDocWorkReady(tx, id);
	else if (state !== undefined) changes?.delete(`doc_work:${id}`);
}

export function recordDocWorkReady(tx: Tx, id: string) {
	changesByTransaction
		.get(tx)
		?.set(`doc_work:${id}`, { topic: "doc_work", id });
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
			const changes = new Map<string, Change>();
			changesByTransaction.set(tx, changes);
			const result = await save(tx, ...args);
			changesByTransaction.delete(tx);
			this.#notices = [];
			if (changes.size) {
				const {
					rows: [owner],
				} = await sql<{
					id: string | null;
				}>`select ${ACTING_USER} as id`.execute(tx);
				const userId = owner?.id;
				if (userId)
					this.#notices = Array.from(changes.values(), ({ id, topic }) => ({
						id,
						topic,
						version: null,
						audience: {
							kind: topic === "doc_turn" ? "user_tabs" : "user_mac",
							userId,
						},
					}));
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
