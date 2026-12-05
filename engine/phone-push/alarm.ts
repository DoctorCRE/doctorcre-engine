import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import {
	admitDocPhonePush,
	drainPhonePush,
	type SchedulePush,
} from "./outbox.ts";
import type { PhonePushBindings } from "./routes.ts";
import { evaluateDealWatches } from "./watches.ts";
import { phonePushConfig, sendPhonePush } from "./web-push.ts";

export async function runPhonePushAlarm(
	env: PhonePushBindings,
	{
		armEarlier,
		now: fixedTime,
		groupQuiet = false,
		http = fetch,
	}: {
		armEarlier: SchedulePush;
		now?: Date;
		groupQuiet?: boolean;
		http?: typeof fetch;
	},
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) return;
	const now = fixedTime ?? new Date();
	const config = await phonePushConfig(env).catch((error) => {
		console.warn("Phone push configuration failed", {
			kind: failureKind(error),
		});
		return null;
	});
	const target = {
		origin: config?.origin ?? "",
		keyVersion: config?.keyVersion ?? "",
	};
	const partners = await nextTransaction(writer, "save", (tx) =>
		tx
			.selectFrom("app_user")
			.select("id")
			.where("is_account_partner", "=", true)
			.orderBy("id")
			.execute(),
	);
	for (const { id: userId } of partners) {
		await nextTransaction(writer, "save", (tx) =>
			evaluateDealWatches(tx, { userId, ...target, now }),
		);
		if (!config) continue;
		const due = await nextTransaction(writer, "save", (tx) =>
			admitDocPhonePush(tx, userId, config, now, groupQuiet),
		);
		if (due !== null) await armEarlier(due);
	}
	if (!config) return;
	const due = await drainPhonePush({
		writer,
		...config,
		...(fixedTime && { now: fixedTime }),
		armEarlier,
		send: (job) => sendPhonePush(config, job, fixedTime ?? new Date(), http),
	});
	if (due !== null) await armEarlier(due);
}
