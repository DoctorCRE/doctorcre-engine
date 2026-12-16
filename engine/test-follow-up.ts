import { randomUUID } from "node:crypto";
import type { Client } from "pg";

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
	{
		age = 12,
		sender = `${deal}@example.test`,
		to = [] as string[],
		subject = "Site tour",
		body = "Can we tour the site?",
	} = {},
) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		a as (insert into activity (id, kind, happened_at)
			select $1::uuid, 'email', now() - make_interval(days => $2) from stamp returning id),
		mail as (insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			select id, id || '@example.test', $3, $8, $4, $5
			from a returning activity_id),
		recipients as (insert into email_recipient (activity_id, position, address, kind)
			select activity_id, position - 1, address, 'to'
			from mail, unnest($9::text[]) with ordinality as listed (address, position)),
		mailbox as (insert into email_mailbox select activity_id, $6::uuid from mail)
		insert into activity_about (activity_id, deal_id) select activity_id, $7 from mail`,
		[id, age, sender, body, conversation, mailbox, deal, subject, to],
	);
	return id;
}
