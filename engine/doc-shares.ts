import type { Context, Env } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Refusal } from "./answer.ts";
import { readCanonicalDocMail } from "./doc-mail.ts";
import { prepareDocShareTurn, projectedShare } from "./doc-reads.ts";
import { setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";
import { isWeeklyConversation } from "./weekly-call/composition.ts";

type DocTransaction = Transaction<DB>;
type ProjectedShare = z.infer<typeof projectedShare>;

type ShareReject = (
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
) => never;

type ShareJsonContext = { req: { json: () => Promise<unknown> } };

type ReadCanonicalMail = (
	tx: DocTransaction,
	recipient: string,
	id: string,
) => Promise<unknown>;

export type DocSharePorts<E extends Env> = {
	reject: ShareReject;
	transact: <T>(
		c: Context<E>,
		action: (tx: DocTransaction) => Promise<T>,
	) => Promise<T>;
	lockChat: (tx: DocTransaction, id: string) => Promise<void>;
	withoutCapabilities: <T>(context: T) => unknown;
	branchHistory: (id: string | RawBuilder<unknown>) => RawBuilder<unknown>;
	turnsOnBranch: RawBuilder<unknown>;
	actingUser: RawBuilder<string>;
};

const shareUserId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const shareRecipient = z.strictObject({ recipient_user_id: shareUserId });
const shareReview = z.strictObject({
	review_token: z.string().regex(/^[a-f0-9]{64}$/),
});
const createShare = shareRecipient.extend(shareReview.shape);

export async function shareRequest<T>(
	c: ShareJsonContext,
	shape: z.ZodType<T>,
	reject: ShareReject,
) {
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const parsed = shape.safeParse(body);
	if (!parsed.success)
		return reject(
			422,
			"invalid_field_value",
			parsed.error.issues
				.map(({ path }) => path.join("."))
				.filter(Boolean)
				.concat(
					parsed.error.issues.flatMap((issue) =>
						issue.code === "unrecognized_keys" ? issue.keys : [],
					),
				),
		);
	return parsed.data;
}

export function shareView(
	id: string,
	recipient: string | null,
	{ turns: projected, withheld_turn_count }: ProjectedShare,
) {
	const turns = projected.map(({ view }) => view);
	return {
		read_only: true as const,
		turns,
		withheld_turn_count,
		review_token: sortedHash({
			id: id.toLowerCase(),
			recipient,
			turns,
			withheld_turn_count,
		}),
	};
}

export async function projectCitedShareMail(
	tx: DocTransaction,
	approved: ProjectedShare,
	recipient: string,
	readCanonicalMail: ReadCanonicalMail,
) {
	const checked = new Map<string, boolean>();
	for (const [index, { view }] of approved.turns.entries()) {
		for (const { ref } of view.answer.sources) {
			if (ref.kind !== "email") continue;
			if (!checked.has(ref.id))
				checked.set(
					ref.id,
					Boolean(await readCanonicalMail(tx, recipient, ref.id)),
				);
			if (!checked.get(ref.id))
				return {
					turns: approved.turns.slice(0, index),
					withheld_turn_count:
						approved.withheld_turn_count + approved.turns.length - index,
				};
		}
	}
	return approved;
}

export function createDocShareHandlers<E extends Env>(ports: DocSharePorts<E>) {
	const {
		reject,
		transact,
		lockChat,
		withoutCapabilities,
		branchHistory,
		turnsOnBranch,
		actingUser,
	} = ports;

	async function shareList(c: Context<E>, conversation?: string) {
		if (conversation !== undefined && !isUuid(conversation))
			return reject(404, "not_found");
		return c.json(
			await transact(c, async (tx) => {
				if (conversation === undefined) {
					const { rows: shares } = await sql<{
						share_id: string;
						created_at: string;
					}>`
					select id as share_id, to_jsonb(created_at) #>> '{}' as created_at
					from doc_chat_share where recipient_user_id = ${actingUser} and revoked_at is null
					order by created_at desc, id desc`.execute(tx);
					return { shares };
				}
				await lockChat(tx, conversation);
				const [
					{
						rows: [recipientRow],
					},
					{ rows: shares },
				] = [
					await sql<{ recipients: { id: string; name: string }[] | null }>`
					select jsonb_agg(jsonb_build_object('id', u.id, 'name', p.name) order by p.name, u.id) as recipients
					from app_user u join party p on p.id = u.id
					where u.is_account_partner and u.id <> ${actingUser}`.execute(tx),
					await sql<{
						share_id: string;
						recipient_user_id: string;
						created_at: string;
					}>`
					select id as share_id, recipient_user_id, to_jsonb(created_at) #>> '{}' as created_at
					from doc_chat_share where conversation_id = ${conversation}
						and owner_user_id = ${actingUser} and revoked_at is null
					order by created_at desc, id desc`.execute(tx),
				];
				return { recipients: recipientRow?.recipients ?? [], shares };
			}),
		);
	}

	async function previewOrCreateShare(
		c: Context<E>,
		id: string,
		create: boolean,
	) {
		if (!isUuid(id)) return reject(404, "not_found");
		const request = create
			? await shareRequest(c, createShare, reject)
			: await shareRequest(c, shareRecipient, reject);
		return transact(c, async (tx) => {
			await lockChat(tx, id);
			if (await isWeeklyConversation(tx, id)) return reject(404, "not_found");
			const recipient = await tx
				.selectFrom("app_user")
				.select(["id", actingUser.as("sender")])
				.where("id", "=", request.recipient_user_id)
				.where("id", "<>", actingUser)
				.where("is_account_partner", "=", true)
				.executeTakeFirst();
			if (!recipient)
				return reject(422, "invalid_field_value", ["recipient_user_id"]);
			const { rows } = await sql<
				Parameters<typeof prepareDocShareTurn>[0] & { private_home: boolean }
			>`${branchHistory(id)}, home as (
					select min(t.position) as first_private ${turnsOnBranch} and t.context ? 'home_note'
				)
				select coalesce(t.position >= (select first_private from home), false) as private_home,
					t.id, to_jsonb(t.created_at) #>> '{}' as created_at, t.question,
					t.answer, t.context, t.share_sources, t.has_question_files,
					to_jsonb(t) @> '{"continuity_sources_complete":true}'::jsonb as continuity_sources_complete ${turnsOnBranch}
				and t.state = 'answered' and not coalesce(t.context ? 'second_opinion_of', false)
				order by t.position`.execute(tx);
			const history = JSON.stringify(
				rows
					.filter((turn) => !turn.private_home)
					.map((turn) =>
						prepareDocShareTurn({
							...turn,
							context: withoutCapabilities(turn.context),
						}),
					),
			);
			const {
				rows: [projection],
			} = await sql`
				select turns, ${rows.length}::integer - jsonb_array_length(turns) as withheld_turn_count
				from doc_share_visible_turns_v2(${history}::jsonb, ${recipient.id}::uuid) as turns
				limit 1
			`.execute(tx);
			let approved = projectedShare.parse(projection);
			if (
				approved.turns.some(({ view }) =>
					view.answer.sources.some(({ ref }) => ref.kind === "email"),
				)
			) {
				await setNextReadViewer(tx, recipient.id);
				approved = await projectCitedShareMail(
					tx,
					approved,
					recipient.id,
					readCanonicalDocMail,
				);
				await setNextReadViewer(tx, recipient.sender);
			}
			const view = shareView(id, recipient.id, approved);
			if (!("review_token" in request)) return c.json(view);
			if (request.review_token !== view.review_token)
				return reject(409, "version_conflict");
			if (!approved.turns.length)
				return reject(422, "invalid_field_value", ["review_token"]);
			const {
				rows: [share],
			} = await sql<{ share_id: string }>`
				insert into doc_chat_share (conversation_id, owner_user_id, recipient_user_id,
					approved_history, withheld_turn_count)
				values (${id}, ${actingUser}, ${recipient.id}, ${JSON.stringify(approved.turns)}::jsonb,
					${approved.withheld_turn_count})
				returning id as share_id
			`.execute(tx);
			if (!share) throw new Error("Doc chat share insert returned no row");
			return c.json(share, 201);
		});
	}

	async function readOrContinueShare(
		c: Context<E>,
		id: string,
		continuation: boolean,
	) {
		if (!isUuid(id)) return reject(404, "not_found");
		const request =
			continuation && (await shareRequest(c, shareReview, reject));
		return transact(c, async (tx) => {
			const {
				rows: [share],
			} = await sql<{
				recipient: string;
			}>`select *, ${actingUser} as recipient from read_doc_chat_share_v2(${id}::uuid) limit 1`.execute(
				tx,
			);
			if (!share) return reject(404, "not_found");
			const approved = await projectCitedShareMail(
				tx,
				projectedShare.parse(share),
				share.recipient,
				readCanonicalDocMail,
			);
			const view = shareView(id, null, approved);
			if (!request) return c.json(view);
			if (request.review_token !== view.review_token || !approved.turns.length)
				return reject(409, "version_conflict");
			const { id: conversation_id } = await tx
				.insertInto("doc_conversation")
				.values({ owner_user_id: actingUser })
				.returning("id")
				.executeTakeFirstOrThrow();
			await sql`
				insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
					request_hash, question, state, answer, share_sources, answered_by, continuity_sources_complete)
				select ${conversation_id}, ${actingUser}, position, gen_random_uuid(),
					${view.review_token}, turn #>> '{view,question}', 'answered',
					turn #> '{view,answer}', turn -> 'evidence', null,
					turn @> '{"continuity_sources_complete":true}'::jsonb
				from jsonb_array_elements(${JSON.stringify(approved.turns)}::jsonb)
					with ordinality as history(turn, position)
			`.execute(tx);
			return c.json({ conversation_id }, 201);
		});
	}

	async function revokeShare(c: Context<E>, id: string) {
		if (!isUuid(id)) return reject(404, "not_found");
		await shareRequest(c, z.strictObject({}), reject);
		const share = await transact(c, async (tx) => {
			await sql`update doc_chat_share set revoked_at = clock_timestamp()
				where id = ${id} and owner_user_id = ${actingUser} and revoked_at is null`.execute(
				tx,
			);
			const {
				rows: [share],
			} = await sql<{ share_id: string; revoked_at: string }>`
				select id as share_id, to_jsonb(revoked_at) #>> '{}' as revoked_at from doc_chat_share
				where id = ${id} and owner_user_id = ${actingUser}`.execute(tx);
			if (!share) return reject(404, "not_found");
			return share;
		});
		return c.json(share);
	}

	return {
		shareList,
		previewOrCreateShare,
		readOrContinueShare,
		revokeShare,
	};
}
