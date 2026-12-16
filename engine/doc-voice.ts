import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import {
	type VoiceChange,
	voice,
	voiceCandidates,
	voiceChange,
	voicePreview,
	voiceQuery,
	voiceReceipt,
	voiceSource,
} from "../shared/doc-voice.ts";
import { isoMillis, Refusal, refuse } from "./answer.ts";
import { containing } from "./doc-text.ts";
import { sqlState } from "./failure.ts";
import { beforeEmailHistory } from "./leads/email-history.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { SaveRefusal } from "./save.ts";

type Tx = Transaction<DB>;
type Env = NextSaveEnv & {
	Variables: Partial<Pick<PartnerSessionEnv["Variables"], "partnerSession">>;
};
const forbidden = new Refusal(403, "AUTHORIZATION_REFUSED");
const invalid = new Refusal(400, "invalid_field_value");
const missing = new Refusal(404, "not_found");
const unavailable = new Refusal(503, "database_unavailable");
const partner = sql<string | null>`knowledge_partner()`;

export function voiceMail(tx: Tx, owner: string) {
	return tx
		.selectFrom("email as e")
		.innerJoin("email_mailbox as m", (join) =>
			join
				.onRef("m.activity_id", "=", "e.activity_id")
				.on("m.user_id", "=", partner),
		)
		.innerJoin("party_email as sender", (join) =>
			join
				.onRef("sender.party_id", "=", "m.user_id")
				.onRef("sender.address", "=", "e.sender"),
		)
		.where("m.user_id", "=", owner);
}

async function candidates(tx: Tx, owner: string, query: string) {
	const pattern = containing(query);
	const items = await voiceMail(tx, owner)
		.innerJoin("activity as a", "a.id", "e.activity_id")
		.where((eb) =>
			eb.or([
				eb("e.subject", "ilike", pattern),
				eb("e.body", "ilike", pattern),
				eb("e.sender", "ilike", pattern),
				eb("e.sender_name", "ilike", pattern),
			]),
		)
		.select([
			"e.activity_id",
			"e.subject",
			isoMillis(sql.ref("a.happened_at")).as("happened_at"),
		])
		.orderBy("a.happened_at", "desc")
		.orderBy("e.activity_id")
		.limit(15)
		.execute();
	return voiceCandidates.parse({ items });
}

async function preview(tx: Tx, owner: string, id: string) {
	const mail = await voiceMail(tx, owner)
		.select("e.authored")
		.where("e.activity_id", "=", id)
		.executeTakeFirst();
	if (!mail) throw new SaveRefusal(missing);
	const { authored } = mail;
	return voicePreview.parse({
		authored:
			authored && beforeEmailHistory(authored) !== authored ? null : authored,
	});
}

function curatorRow(tx: Tx) {
	return tx
		.selectFrom("doc_voice_curator")
		.select("partner")
		.where("singleton", "=", true);
}

async function readVoice(tx: Tx, owner: string) {
	const { curator, personal, rows } = await tx
		.selectNoFrom((eb) => [
			eb.exists(curatorRow(tx)).as("curator"),
			jsonArrayFrom(
				tx
					.selectFrom("doc_voice_private")
					.select(["id", "activity_id", "audience", "purpose", "sample"])
					.where("owner_user_id", "=", owner)
					.orderBy("id"),
			).as("personal"),
			jsonArrayFrom(
				tx
					.selectFrom("doc_voice_house")
					.select(["id", "kind", "audience", "purpose", "sample"])
					.orderBy("id"),
			).as("rows"),
		])
		.executeTakeFirstOrThrow();
	const house = rows.map((row) =>
		row.kind === "profile"
			? { id: row.id, kind: row.kind, sample: row.sample }
			: row,
	);
	return voice.parse({ curator, personal, house });
}

async function verifyPartner(tx: Tx, owner: string | undefined) {
	const actor = await tx
		.selectNoFrom(partner.as("id"))
		.executeTakeFirstOrThrow();
	if (!actor.id || actor.id !== owner) throw new SaveRefusal(forbidden);
	return actor.id;
}

async function read(
	c: Context<Env>,
	run: (tx: Tx, owner: string) => Promise<unknown>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, unavailable);
	const owner = c.get("partnerSession")?.appUserId;
	try {
		const result = await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return run(tx, await verifyPartner(tx, owner));
			},
		);
		return c.json(result);
	} catch (error) {
		return refuse(
			c,
			error instanceof SaveRefusal ? error.refusal : unavailable,
		);
	}
}

async function changeVoice(tx: Tx, owner: string, change: VoiceChange) {
	if (change.action === "select") {
		const { activity_id, audience, purpose, sample } = change;
		return tx
			.insertInto("doc_voice_private")
			.columns(["activity_id", "audience", "purpose", "sample"])
			.expression(
				voiceMail(tx, owner)
					.where("e.activity_id", "=", activity_id)
					.select([
						"e.activity_id",
						sql<string>`${audience}`.as("audience"),
						sql<string>`${purpose}`.as("purpose"),
						sql<string>`${sample}`.as("sample"),
					]),
			)
			.returning("id")
			.executeTakeFirst();
	}
	if (
		(change.action === "approve" || change.scope === "house") &&
		!(await curatorRow(tx).executeTakeFirst())?.partner
	)
		throw new SaveRefusal(forbidden);
	if (change.action === "approve") {
		return tx
			.insertInto("doc_voice_house")
			.values(change.reviewed)
			.returning("id")
			.executeTakeFirst();
	}
	const table =
		change.scope === "personal" ? "doc_voice_private" : "doc_voice_house";
	return tx
		.deleteFrom(table)
		.where("id", "=", change.id)
		.returning("id")
		.executeTakeFirst();
}

function save(c: Context<Env>) {
	const owner = c.get("partnerSession")?.appUserId;
	return answerNextSave<VoiceChange>(
		c,
		"doc-voice",
		(body) => voiceChange.safeParse(body).data ?? invalid,
		async (tx, change) => {
			const actor = await verifyPartner(tx, owner);
			try {
				const row = await changeVoice(tx, actor, change);
				if (!row) throw new SaveRefusal(missing);
				return row;
			} catch (error) {
				if (sqlState(error) === "23505")
					throw new SaveRefusal(new Refusal(409, "version_conflict"));
				if (sqlState(error) === "23503") throw new SaveRefusal(missing);
				throw error;
			}
		},
		200,
		undefined,
		{ partnerReceipt: true },
		async (tx, _input, { id, replayed }) => {
			if (replayed) await verifyPartner(tx, owner);
			return voiceReceipt.parse({ id });
		},
	);
}

export const docVoiceRoutes = new Hono<Env>()
	.use(
		"/voice/*",
		async (c, next) => {
			c.header("Cache-Control", "no-store");
			const params = new URL(c.req.url).searchParams;
			const session = c.get("partnerSession");
			if (
				!session ||
				session.readOnly ||
				c.get("stamp")?.job ||
				c.req.header("Engine-Job") !== undefined ||
				params.has("cover") ||
				session.actor.slug !== c.get("partner")?.slug
			)
				return refuse(c, forbidden);
			if (
				params.size ||
				(c.req.method === "POST" &&
					!/^application\/json(?:;|$)/i.test(
						c.req.header("Content-Type") ?? "",
					))
			)
				return refuse(c, new Refusal(400, "invalid_json"));
			await next();
		},
		userStamp,
	)
	.get("/voice", (c) => read(c, readVoice))
	.post("/voice", save)
	.post("/voice/candidates", async (c) => {
		const input = voiceQuery.safeParse(await c.req.json().catch(() => null));
		if (!input.success) return refuse(c, invalid);
		return read(c, (tx, owner) => candidates(tx, owner, input.data.query));
	})
	.post("/voice/preview", async (c) => {
		const input = voiceSource.safeParse(await c.req.json().catch(() => null));
		if (!input.success) return refuse(c, invalid);
		return read(c, (tx, owner) => preview(tx, owner, input.data.activity_id));
	});
