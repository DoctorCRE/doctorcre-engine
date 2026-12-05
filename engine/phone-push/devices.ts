import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "../next-database.d.ts";

export type PushSession = { id: string; appUserId: string; origin: string };

export function isPushEndpoint(value: string) {
	return /^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|web\.push\.apple\.com)\/[^\s\\#]+$/.test(
		value,
	);
}

const command = {
	installation_id: z.uuid().transform((id) => id.toLowerCase()),
	idempotency_key: z.uuid(),
	base_generation: z.int32().min(0),
};
export const revokeInput = z.strictObject(command);
export const registerInput = z.strictObject({
	...command,
	endpoint: z.string().max(2048).refine(isPushEndpoint),
	p256dh: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
	auth: z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/),
	vapid_key_version: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
});

type DeviceCommand =
	| { kind: "register"; input: z.infer<typeof registerInput> }
	| { kind: "revoke"; input: z.infer<typeof revokeInput> };
type Receipt = {
	installation_id: string;
	generation: number;
	state: "active" | "revoked";
};
type Device = Omit<Receipt, "state"> & {
	state: Receipt["state"] | "expired";
	endpoint: string | null;
	p256dh: string | null;
	auth: string | null;
	key_version: string | null;
};

const digest = (data: unknown) =>
	createHash("sha256").update(JSON.stringify(data)).digest("hex");
const currentSession = (session: PushSession, now: Date) => sql`
	select session_id, auth_user_id, user_id, origin from partner_push_session
	where session_id = ${session.id} and user_id = ${session.appUserId}::uuid
		and origin = ${session.origin} and expires_at > ${now.toISOString()}::timestamptz
`;

export async function pushDevices(
	tx: Transaction<DB>,
	session: PushSession,
	now: Date,
) {
	const { rows } = await sql<Device>`
		select d.installation_id, d.generation, d.state, d.endpoint, d.p256dh, d.auth, d.key_version
		from partner_push_device d join (${currentSession(session, now)}) s using (session_id, user_id, origin)
		order by d.installation_id
	`.execute(tx);
	return rows.map(({ endpoint, p256dh, auth, key_version, ...device }) => ({
		...device,
		vapid_key_version: key_version,
		subscription_hash: endpoint ? digest([endpoint, p256dh, auth]) : null,
	}));
}

export class PushDeviceConflict extends Error {}

async function replayPushCommand(
	tx: Transaction<DB>,
	sessionId: string,
	request: DeviceCommand,
	fingerprint: string,
) {
	const {
		rows: [prior],
	} = await sql<Receipt & { fingerprint: string }>`
		select installation_id, generation, state, fingerprint from partner_push_command
		where session_id = ${sessionId} and command_id = ${request.input.idempotency_key}::uuid
	`.execute(tx);
	if (!prior) return;
	const { fingerprint: recorded, ...receipt } = prior;
	// Older receipts hashed the command key with the caller's original casing.
	if (recorded !== fingerprint && recorded !== digest(request))
		throw new PushDeviceConflict("key_reuse");
	return { ...receipt, replayed: true };
}

export async function writePushDevice(
	tx: Transaction<DB>,
	session: PushSession,
	request: DeviceCommand,
	now: Date,
) {
	const { installation_id, idempotency_key, base_generation } = request.input;
	const fingerprint = digest({
		...request,
		input: { ...request.input, idempotency_key: idempotency_key.toLowerCase() },
	});
	await sql`select pg_advisory_xact_lock(hashtextextended('push-session:' || ${session.id}, 0))`.execute(
		tx,
	);
	const {
		rows: [proof],
	} = await sql`${currentSession(session, now)}`.execute(tx);
	if (!proof) throw new PushDeviceConflict("session_changed");
	const prior = await replayPushCommand(tx, session.id, request, fingerprint);
	if (prior) return prior;

	const {
		rows: [device],
	} = await sql<{ generation: number }>`
		select generation from partner_push_device
		where session_id = ${session.id} and installation_id = ${installation_id}::uuid
		for update
	`.execute(tx);
	if ((device?.generation ?? 0) !== base_generation)
		throw new PushDeviceConflict("generation_changed");

	const subscription = request.kind === "register" ? request.input : null;
	const state = subscription ? "active" : "revoked";
	const generation = base_generation + 1;
	if (subscription) {
		await sql`select pg_advisory_xact_lock(hashtextextended('push-endpoint:' || ${subscription.endpoint}, 0))`.execute(
			tx,
		);
		const {
			rows: [owner],
		} = await sql<{ origin: string; p256dh: string; auth: string }>`
			select origin, p256dh, auth from partner_push_device where endpoint = ${subscription.endpoint}
			and state = 'active' and (session_id, installation_id) <> (${session.id}, ${installation_id}::uuid)
			for update
		`.execute(tx);
		if (
			owner &&
			(owner.origin !== session.origin ||
				owner.p256dh !== subscription.p256dh ||
				owner.auth !== subscription.auth)
		)
			throw new PushDeviceConflict("endpoint_owned");
		if (owner)
			await sql`
			update partner_push_device set state = 'expired', endpoint = null, p256dh = null, auth = null, key_version = null
			where endpoint = ${subscription.endpoint} and state = 'active'
		`.execute(tx);
	}

	const saved = await sql`
		insert into partner_push_device (session_id, auth_user_id, user_id, origin,
			installation_id, generation, state, endpoint, p256dh, auth, key_version)
		select session_id, auth_user_id, user_id, origin, ${installation_id}::uuid, ${generation},
			${state}, ${subscription?.endpoint ?? null}, ${subscription?.p256dh ?? null},
			${subscription?.auth ?? null}, ${subscription?.vapid_key_version ?? null}
		from (${currentSession(session, now)}) s
		on conflict (session_id, installation_id) do update set
			(generation, state, endpoint, p256dh, auth, key_version) =
			(excluded.generation, excluded.state, excluded.endpoint, excluded.p256dh, excluded.auth, excluded.key_version)
		returning id
	`.execute(tx);
	if (!saved.rows.length) throw new PushDeviceConflict("session_changed");
	const command = await sql`
		insert into partner_push_command (session_id, command_id, fingerprint, installation_id, generation, state)
		values (${session.id}, ${idempotency_key}::uuid, ${fingerprint}, ${installation_id}::uuid, ${generation}, ${state})
		on conflict (session_id, command_id) do nothing
		returning command_id
	`.execute(tx);
	if (!command.rows.length) throw new PushDeviceConflict("key_reuse");
	return { installation_id, generation, state, replayed: false };
}
