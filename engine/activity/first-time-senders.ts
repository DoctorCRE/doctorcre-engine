import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	FirstTimeSenderReceipt,
	FirstTimeSenders,
	NotOursRequest,
	StartLeadRequest,
} from "../../shared/first-time-senders.ts";
import { isoMillis, Refusal } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { homeDayAt } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import {
	answerNextSave,
	answerStampedRead,
	type NextSaveEnv,
} from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import { lockAddress } from "../parties/contact.ts";
import { addProspect } from "../prospects/add.ts";
import { fit, isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { bulkMailSender } from "./filing-evidence.ts";

type Captured = {
	message_id: string;
	sender: string;
	sender_name: string | null;
	recipients: { address: string }[];
	subject: string;
	body: string;
	split?: { authored: string };
	bulk?: boolean;
};

const PREVIEW_LENGTH = 280;

export function mailPreview(text: string) {
	const characters = [...text.replace(/\s+/gu, " ").trim()];
	return characters.length <= PREVIEW_LENGTH
		? characters.join("")
		: `${characters
				.slice(0, PREVIEW_LENGTH - 1)
				.join("")
				.trimEnd()}…`;
}

/**
 * Keeps an email nothing on file knows for its mailbox owner, unless it reads as bulk mail.
 * Mail that does not name the partner in To or Cc came through a list or a blind copy.
 */
export async function recordFirstTimeSender(
	tx: Transaction<DB>,
	email: Captured,
	received_at: string,
) {
	if (email.bulk || bulkMailSender(email.sender)) return false;
	const addressed = email.recipients.map(({ address }) => address);
	const {
		rows: [result],
	} = await sql<{ recorded: boolean }>`
		with mailbox as (
			select u.id from app_user u
			where u.id = ${ACTING_USER} and u.is_account_partner
				and exists (select from party_email p where p.party_id = u.id and p.address = any(${addressed}::text[]))
		), recorded as (
			insert into first_time_sender_email (mailbox_user_id, message_id, sender, sender_name, subject, preview, received_at, state)
			select m.id, ${email.message_id}, ${email.sender}, ${email.sender_name}, ${email.subject},
				${mailPreview(email.split?.authored ?? email.body)}, ${received_at},
				case when exists (
					select from first_time_sender_email n
					where n.mailbox_user_id = m.id and n.sender = ${email.sender} and n.state = 'not_ours'
				) then 'not_ours' else 'new' end
			from mailbox m
			on conflict do nothing
		)
		select exists (select from mailbox) as recorded
	`.execute(tx);
	return result?.recorded === true;
}

export async function readFirstTimeSenders(
	tx: Transaction<DB>,
): Promise<FirstTimeSenders> {
	const day = homeDayAt();
	const start = sql`((${day} - 6)::timestamp at time zone 'America/Chicago')`;
	const end = sql`((${day} + 1)::timestamp at time zone 'America/Chicago')`;
	const {
		rows: [feed],
	} = await sql<Omit<FirstTimeSenders, "count">>`
		select ${day}::text as day,
			coalesce(json_agg(json_build_object(
				'message_id', f.message_id, 'sender', f.sender, 'sender_name', f.sender_name,
				'subject', f.subject, 'preview', f.preview, 'received_at', ${isoMillis(sql.ref("f.received_at"))}
			) order by f.received_at desc, f.message_id) filter (where f.message_id is not null), '[]') as items
		from (select) today
		left join first_time_sender_email f on f.mailbox_user_id = knowledge_partner() and f.state = 'new'
			and f.recorded_at >= ${start} and f.recorded_at < ${end}
			and not exists (select from party_email p where p.address = f.sender)
	`.execute(tx);
	if (!feed) throw new Error("The new senders read returns one row");
	const items = feed.items.filter((item) => !bulkMailSender(item.sender));
	return { ...feed, count: items.length, items };
}

async function sourceSender(tx: Transaction<DB>, message_id: string) {
	const source = await tx
		.selectFrom("first_time_sender_email")
		.select(["sender", "state"])
		.where("mailbox_user_id", "=", sql<string>`knowledge_partner()`)
		.where("message_id", "=", message_id)
		.executeTakeFirst();
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (source.state !== "new")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	return source.sender;
}

async function settleSender(
	tx: Transaction<DB>,
	sender: string,
	state: FirstTimeSenderReceipt["state"],
) {
	await tx
		.updateTable("first_time_sender_email")
		.set({ state })
		.where("mailbox_user_id", "=", sql<string>`knowledge_partner()`)
		.where("sender", "=", sender)
		.where("state", "=", "new")
		.execute();
}

async function notOurs(
	tx: Transaction<DB>,
	{ message_id }: NotOursRequest,
): Promise<FirstTimeSenderReceipt> {
	const sender = await sourceSender(tx, message_id);
	await settleSender(tx, sender, "not_ours");
	return { message_id, sender, state: "not_ours", party_id: null };
}

// The lead takes the sender's address, so later mail from them files like any contact's.
async function startLead(
	tx: Transaction<DB>,
	{ idempotency_key, message_id, name }: StartLeadRequest,
): Promise<FirstTimeSenderReceipt> {
	const sender = await sourceSender(tx, message_id);
	await lockAddress(tx, sender);
	const known = await tx
		.selectFrom("party_email")
		.select("party_id")
		.where("address", "=", sender)
		.executeTakeFirst();
	if (known)
		throw new SaveRefusal(
			new Refusal(409, "sender_known", { party_id: known.party_id }),
		);
	const { party_id } = await addProspect(tx, {
		idempotency_key,
		name: name.trim(),
		kind: "person",
		how_found: "inbound",
	});
	await tx
		.insertInto("party_email")
		.values({
			party_id,
			address: sender,
			label: "work",
			is_primary: true,
			changed_at: sql<string>`now()`,
		})
		.execute();
	await settleSender(tx, sender, "kept");
	return { message_id, sender, state: "kept", party_id };
}

const NOT_OURS = { idempotency_key: isUuid, message_id: isStoredText };
const parseNotOurs = (body: JsonObject) =>
	fit(body, NOT_OURS, ["idempotency_key", "message_id"]);
const parseStartLead = (body: JsonObject) => {
	const request = fit(body, { ...NOT_OURS, name: isStoredText }, [
		"idempotency_key",
		"message_id",
		"name",
	]);
	if (request instanceof Refusal || request.name.trim()) return request;
	return new Refusal(400, "invalid_field_value", { fields: ["name"] });
};
const owned = { partnerReceipt: true } as const;

export const firstTimeSenderRoutes = new Hono<NextSaveEnv>()
	.get("/home/first-time-senders", (c) =>
		answerStampedRead(c, readFirstTimeSenders),
	)
	.post("/home/first-time-senders/not-ours", (c) =>
		answerNextSave(
			c,
			"first-time-sender-not-ours",
			parseNotOurs,
			notOurs,
			200,
			undefined,
			owned,
		),
	)
	.post("/home/first-time-senders/lead", (c) =>
		answerNextSave(
			c,
			"first-time-sender-lead",
			parseStartLead,
			startLead,
			201,
			undefined,
			owned,
		),
	);
