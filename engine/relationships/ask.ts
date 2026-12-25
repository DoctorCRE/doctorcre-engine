import { type SqlBool, sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type { Evidence, Named } from "../../shared/relationships-core.ts";
import type {
	AskBasis,
	AskCommand,
	AskReceipt,
	AskResponse,
	AskResponseCommand,
	AskResponseReceipt,
} from "../../shared/relationships-intro.ts";
import { Refusal } from "../answer.ts";
import { homeDay, homeDayAt } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	createStep,
	lockStepForLifecycle,
	lockSubject,
} from "../next-steps.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { readHeldParty } from "./candidates.ts";
import { type Link, linkOf, linkRecipient } from "./intro-facts.ts";
import { askBasis, handoffVersion } from "./intro-options.ts";

const refuse = (...refusal: ConstructorParameters<typeof Refusal>): never => {
	throw new SaveRefusal(new Refusal(...refusal));
};
const invalid = (field: string) =>
	refuse(400, "invalid_field_value", { fields: [field] });

async function partyNamed(tx: Transaction<DB>, id: string): Promise<Named> {
	const party = await tx
		.selectFrom("party")
		.select(["id", "name"])
		.where("id", "=", id)
		.executeTakeFirst();
	return party ?? refuse(404, "not_found");
}

async function linkBetween(
	tx: Transaction<DB>,
	linkId: string,
	connector: string,
	target: string,
) {
	const {
		rows: [found],
	} = await sql<{ link: Link; party_id: string; other_party_id: string }>`
		select ${linkOf} as link, l.party_id, l.other_party_id
		from party_link l ${linkRecipient} where l.id = ${linkId}
	`.execute(tx);
	const { link, party_id, other_party_id } = found ?? refuse(404, "not_found");
	const forward = party_id === connector && other_party_id === target;
	const backward = party_id === target && other_party_id === connector;
	// Knowing goes both ways. An offer to introduce goes only one.
	if (!forward && !(link.kind === "knows" && backward))
		invalid("party_link_id");
	return link;
}

const questions: Record<
	AskBasis,
	(connector: string, target: string) => string
> = {
	offer: (connector, target) =>
		`Ask ${connector} to introduce us to ${target}. They offered to.`,
	recheck: (connector, target) =>
		`Ask ${connector} if their offer to introduce us to ${target} still stands.`,
	acquaintance: (connector, target) =>
		`Ask ${connector} for an introduction to ${target}. They know each other.`,
	roster: (connector, target) =>
		`Ask ${connector} if they know ${target}. Both are named on a deal.`,
};

export async function saveConnectorAsk(
	tx: Transaction<DB>,
	command: AskCommand,
): Promise<AskReceipt> {
	const { party_link_id } = command;
	// A connector has one open ask across both partners, so asks about them queue here.
	await lockSubject(tx, { kind: "party", id: command.connector_party_id });
	const connector = await partyNamed(tx, command.connector_party_id);
	const target = await partyNamed(tx, command.target_party_id);
	const assignee =
		(await tx
			.selectFrom("app_user")
			.select("id")
			.where("id", "=", command.assigned_to_user_id)
			.where("is_account_partner", "=", true)
			.executeTakeFirst()) ?? invalid("assigned_to_user_id");
	const link = party_link_id
		? await linkBetween(tx, party_link_id, connector.id, target.id)
		: undefined;
	const openAsk = await tx
		.selectFrom("connector_ask")
		.select("id")
		.where("connector_party_id", "=", connector.id)
		.where("response", "is", null)
		.executeTakeFirst();
	const held_party_id = await readHeldParty(tx, connector.id, target.id);
	const current_version = handoffVersion({
		connector: connector.id,
		target: target.id,
		link,
		open_ask_id: openAsk?.id,
		held_party_id,
	});
	if (command.version !== current_version)
		refuse(409, "version_conflict", { current_version });
	if (held_party_id)
		refuse(422, "provider_ineligible", { party_id: held_party_id });
	if (openAsk) refuse(409, "ask_already_open", { ask_id: openAsk.id });

	const basis = askBasis(link);
	const { today } = await tx
		.selectNoFrom(sql<string>`${homeDay}::text`.as("today"))
		.executeTakeFirstOrThrow();
	const { next_step_id } = await createStep(tx, {
		party_id: connector.id,
		owner_party_id: assignee.id,
		what: questions[basis](connector.name, target.name),
		due_on: today,
		purpose: "follow_up",
	});
	const ask = await tx
		.insertInto("connector_ask")
		.values({
			connector_party_id: connector.id,
			target_party_id: target.id,
			requested_by_user_id: ACTING_USER,
			assigned_to_user_id: assignee.id,
			basis,
			party_link_id: link?.id ?? null,
			next_step_id,
			changed_at: sql<string>`now()`,
		})
		.returning(["id", "response", "answered_at", "next_step_id"])
		.executeTakeFirstOrThrow();
	return { version: versionOf(ask), ask_id: ask.id, next_step_id };
}

const versionOf = (ask: {
	id: string;
	response: string | null;
	answered_at: string | null;
	next_step_id: string;
}) =>
	sortedHash({
		kind: "ask_response",
		id: ask.id,
		response: ask.response,
		answered_at: ask.answered_at,
		next_step_id: ask.next_step_id,
	});

// Every writer locks the connector, then the step, then the ask. Only the partner who asked hears the answer.
async function lockAsk(tx: Transaction<DB>, id: string) {
	const asked = tx
		.selectFrom("connector_ask")
		.select([
			"id",
			"response",
			"answered_at",
			"next_step_id",
			"connector_party_id",
			"target_party_id",
			"assigned_to_user_id",
		])
		.where("id", "=", id)
		.where("assigned_to_user_id", "=", ACTING_USER);
	const { next_step_id } =
		(await asked.executeTakeFirst()) ?? refuse(404, "not_found");
	await lockStepForLifecycle(tx, next_step_id);
	return (
		(await asked.forNoKeyUpdate().executeTakeFirst()) ??
		refuse(404, "not_found")
	);
}
type LockedAsk = Awaited<ReturnType<typeof lockAsk>>;

async function grantName(
	tx: Transaction<DB>,
	ask: LockedAsk,
	{
		channel,
		expires_on,
	}: Extract<AskResponseCommand, { response: "use_my_name" }>,
) {
	const { granted_on, last } = await tx
		.selectNoFrom([
			sql<string>`${homeDay}::text`.as("granted_on"),
			sql<string>`(${homeDay} + 60)::text`.as("last"),
		])
		.executeTakeFirstOrThrow();
	const expires = expires_on ?? last;
	if (expires <= granted_on || expires > last) invalid("expires_on");
	const scope = {
		connector_party_id: ask.connector_party_id,
		target_party_id: ask.target_party_id,
		granted_to_user_id: ask.assigned_to_user_id,
	};
	await tx
		.updateTable("name_permission")
		.set({ revoked_at: sql<string>`now()` })
		.where((eb) => eb.and(scope))
		.where("used_at", "is", null)
		.where("revoked_at", "is", null)
		.execute();
	const { id } = await tx
		.insertInto("name_permission")
		.values({
			...scope,
			ask_id: ask.id,
			channel,
			granted_on,
			expires_on: expires,
			changed_at: sql<string>`now()`,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
}

// A link dated ahead ends the day it would have started, since a link cannot end before it starts.
const endLinks = (tx: Transaction<DB>, ask: LockedAsk) =>
	tx
		.updateTable("party_link")
		.set({ ended_on: sql<string>`greatest(${homeDay}, started_on)` })
		.where(
			sql<SqlBool>`(party_id, other_party_id) in (
				(${ask.connector_party_id}::uuid, ${ask.target_party_id}::uuid),
				(${ask.target_party_id}::uuid, ${ask.connector_party_id}::uuid))`,
		)
		.where(sql<SqlBool>`(ended_on is null or ended_on > ${homeDay})`)
		.execute();

/** `id` is the ask's. */
export async function saveAskResponse(
	tx: Transaction<DB>,
	command: AskResponseCommand & { id: string },
): Promise<AskResponseReceipt> {
	const ask = await lockAsk(tx, command.id);
	const current_version = versionOf(ask);
	if (command.version !== current_version || ask.response !== null)
		refuse(409, "version_conflict", { current_version });
	// The answer is saved first, so ending the step finds no open ask to close.
	const answered = await tx
		.updateTable("connector_ask")
		.set({ response: command.response, answered_at: sql<string>`now()` })
		.where("id", "=", ask.id)
		.returning(["id", "response", "answered_at", "next_step_id"])
		.executeTakeFirstOrThrow();
	await sql`select complete_next_step(${ask.next_step_id}::uuid, now(), null, null)`.execute(
		tx,
	);
	const version = versionOf(answered);
	if (command.response === "use_my_name")
		return { version, permission_id: await grantName(tx, ask, command) };
	if (command.response === "doesnt_know") await endLinks(tx, ask);
	return { version };
}

type Told = {
	connector: string;
	target: string;
	assignee: string;
};
const asking: Record<AskBasis, (told: Told) => string> = {
	offer: ({ assignee, connector, target }) =>
		`${assignee} is asking ${connector} to introduce us to ${target}.`,
	recheck: ({ assignee, connector, target }) =>
		`${assignee} is asking ${connector} if their offer to introduce us to ${target} still stands.`,
	acquaintance: ({ assignee, connector, target }) =>
		`${assignee} is asking ${connector} for an introduction to ${target}.`,
	roster: ({ assignee, connector, target }) =>
		`${assignee} is asking ${connector} if they know ${target}.`,
};
const answers: Record<AskResponse, (told: Told) => string> = {
	will_introduce: ({ connector, target }) =>
		`${connector} said they will introduce us to ${target}.`,
	use_my_name: ({ assignee, connector, target }) =>
		`${connector} said ${assignee} can use their name with ${target}.`,
	not_now: ({ connector, target }) =>
		`${connector} said not now about ${target}.`,
	doesnt_know: ({ connector, target }) =>
		`${connector} said they do not know ${target}.`,
	step_closed: ({ connector, target }) =>
		`The step to ask ${connector} about ${target} ended without an answer.`,
};

const partnerNames: Record<Partner, string> = { joe: "Joe", dell: "Dell" };

export async function readAskEvidence(
	db: Transaction<DB>,
	askId: string,
): Promise<Evidence | Refusal> {
	const ask = await db
		.selectFrom("connector_ask as a")
		.innerJoin("party as connector", "connector.id", "a.connector_party_id")
		.innerJoin("party as target", "target.id", "a.target_party_id")
		.innerJoin("app_user as assignee", "assignee.id", "a.assigned_to_user_id")
		.innerJoin(
			"app_user as requester",
			"requester.id",
			"a.requested_by_user_id",
		)
		.select([
			"a.id",
			"a.basis",
			"a.response",
			"connector.name as connector",
			"target.name as target",
			"assignee.slug as assigned_to",
			"requester.slug as requested_by",
			sql<string>`${homeDayAt(sql`coalesce(${sql.ref("a.answered_at")}, ${sql.ref("a.created_at")})`)}::text`.as(
				"on",
			),
			sql<boolean>`a.assigned_to_user_id is not distinct from ${ACTING_USER}`.as(
				"can_answer",
			),
		])
		.$narrowType<{
			basis: AskBasis;
			response: AskResponse | null;
			assigned_to: Partner;
			requested_by: Partner;
		}>()
		.where("a.id", "=", askId)
		.executeTakeFirst();
	if (!ask) return new Refusal(404, "not_found");
	const { response, assigned_to } = ask;
	const assignee = partnerNames[assigned_to];
	const told = { connector: ask.connector, target: ask.target, assignee };
	return {
		id: `ask:${ask.id}`,
		sentence: response ? answers[response](told) : asking[ask.basis](told),
		on: ask.on,
		precision: "day",
		trust: "recorded",
		partner: assigned_to,
		provenance:
			response === null
				? `${partnerNames[ask.requested_by]} recorded this ask.`
				: response === "step_closed"
					? "The Home step ended before anyone recorded an answer."
					: `${assignee} recorded this answer.`,
		disagreement: null,
		corrections:
			response === null && ask.can_answer
				? [
						{
							command: "ask-response",
							label: "Record the answer",
							blocked: null,
						},
					]
				: [],
	};
}
