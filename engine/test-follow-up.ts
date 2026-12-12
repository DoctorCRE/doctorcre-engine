import { randomUUID } from "node:crypto";
import type { Client } from "pg";

export const followUpQuote = "Can we tour the site?";
export const followUpAnswer = {
	subject: "Re: Site tour",
	body: "Are you still interested in a tour?",
	quote: followUpQuote,
};
export const openAiReply = (result: object = followUpAnswer) =>
	Response.json({
		choices: [
			{ finish_reason: "stop", message: { content: JSON.stringify(result) } },
		],
	});

export async function quietDeal(db: Client, owner: string) {
	const id = randomUUID();
	const contact = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client_contact', 'Client contact') on conflict do nothing;
		insert into party (id, kind, name) values ('${contact}', 'person', 'Example Contact');
		insert into party_email (party_id, address, label, is_primary)
			values ('${contact}', '${id}@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values ('${id}', 'Example Site ${id}', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${id}', '${contact}', 'client_contact');
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${id}', '${owner}', 'Send survey', current_date - 10);
		commit;`);
	return id;
}

export async function quietEmail(
	db: Client,
	deal: string,
	mailbox: string,
	conversation: string | null,
	{ age = 12, sender = `${deal}@example.test` } = {},
) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		a as (insert into activity (id, kind, happened_at)
			select $1::uuid, 'email', now() - make_interval(days => $2) from stamp returning id),
		mail as (insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			select id, id || '@example.test', $3, 'Site tour', $4, $5
			from a returning activity_id),
		mailbox as (insert into email_mailbox select activity_id, $6::uuid from mail)
		insert into activity_about (activity_id, deal_id) select activity_id, $7 from mail`,
		[id, age, sender, followUpQuote, conversation, mailbox, deal],
	);
	return id;
}

export function followUpBindings(connectionString: string) {
	return {
		FOLLOW_UP_OPENAI_ENABLED: "true",
		FOLLOW_UP_OPENAI_API_KEY: "fixture-openai",
		FOLLOW_UP_OPENAI_MODEL: "fixture-model",
		DATABASE_WRITER: { connectionString },
		DATABASE: { connectionString },
	};
}
