import { sql, type Transaction } from "kysely";
import { portalMailSender } from "../client-portal/mail.ts";
import type { NoticeBindings } from "../client-portal/notices.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { renderSnapshotEmail } from "./email.ts";
import { radarDeliveryDue, radarWeekOf } from "./schedule.ts";
import { personalSnapshot, storeSnapshot } from "./snapshot.ts";

type Delivery = { status: "sent" | "sending" | "failed"; attempts: number };
const maxAttempts = 3;

export function deliveryAction({ existing }: { existing: Delivery | null }) {
	switch (existing?.status) {
		case undefined:
			return "claim";
		case "sent":
			return "skip_sent";
		case "sending":
			return "skip_in_flight";
		case "failed":
			return existing.attempts < maxAttempts ? "retry" : "give_up";
	}
}

type RadarMailBindings = Pick<
	NoticeBindings,
	| "DATABASE_WRITER"
	| "PORTAL_MAIL"
	| "PORTAL_MAIL_SENDER"
	| "ENGINE_ENVIRONMENT"
> & {
	PARTNER_APP_ORIGIN?: string;
};

function mailTransaction<T>(
	writer: string,
	run: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(writer, "save", async (tx) => {
		await stampNextSave(tx, { job: "territory_radar_mail" });
		return run(tx);
	});
}

export async function runTerritoryRadar(env: RadarMailBindings, at: Date) {
	if (radarDeliveryDue({ at }) !== "due") return;
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) return;
	const { PORTAL_MAIL: mail, PARTNER_APP_ORIGIN: origin } = env;
	const sender = portalMailSender(env);
	const weekOf = radarWeekOf({ at });
	const snapshot = await mailTransaction(writer, (tx) =>
		storeSnapshot(tx, weekOf, at),
	);
	if (!snapshot || !mail || !origin) return;
	const { rows: partners } = await nextTransaction(writer, "job", (tx) =>
		sql<{ id: string; address: string | null }>`
			select u.id, (select address from party_email where party_id = u.id
				order by is_primary desc, created_at, id limit 1) as address
			from app_user u where u.is_account_partner order by u.id`.execute(tx),
	);
	let skipped = 0;
	for (const { id: userId, address } of partners) {
		if (!address) {
			skipped++;
			continue;
		}
		await deliverToPartner({
			writer,
			mail,
			sender,
			origin,
			at,
			snapshot,
			userId,
			address,
		});
	}
	return { skipped };
}

async function deliverToPartner({
	writer,
	mail,
	sender,
	origin,
	at,
	snapshot: { id, payload },
	userId,
	address,
}: {
	writer: string;
	mail: NonNullable<RadarMailBindings["PORTAL_MAIL"]>;
	sender: string;
	origin: string;
	at: Date;
	snapshot: NonNullable<Awaited<ReturnType<typeof storeSnapshot>>>;
	userId: string;
	address: string;
}) {
	const message = await mailTransaction(writer, async (tx) => {
		const claim = await sql`
			insert into territory_radar_delivery (snapshot_id, user_id, is_account_partner, status, attempts, claimed_at)
			values (${id}, ${userId}, default, 'sending', 1, ${at})
			on conflict (snapshot_id, user_id) do update set
				status = 'sending', attempts = territory_radar_delivery.attempts + 1,
				claimed_at = excluded.claimed_at, failure_kind = null
			where territory_radar_delivery.status = 'failed'
				and territory_radar_delivery.attempts < ${maxAttempts}
				and territory_radar_delivery.claimed_at < excluded.claimed_at
			returning user_id`.execute(tx);
		if (!claim.rows.length) return;
		const view = await personalSnapshot(tx, payload, userId);
		return renderSnapshotEmail({ snapshot: view, origin });
	});
	if (!message) return;
	let failure: string | null = null;
	try {
		await mail.send({
			...message,
			to: address,
			from: {
				name: "DoctorCRE Territory Radar",
				email: sender,
			},
		});
	} catch (error) {
		failure = failureKind(error);
	}
	await mailTransaction(writer, async (tx) => {
		await sql`
			update territory_radar_delivery
			set status = ${failure ? "failed" : "sent"}, failure_kind = ${failure},
				sent_at = case when ${failure === null} then statement_timestamp() end
			where snapshot_id = ${id} and user_id = ${userId}`.execute(tx);
	});
	if (failure) console.warn("Territory Radar email failed:", failure);
}
