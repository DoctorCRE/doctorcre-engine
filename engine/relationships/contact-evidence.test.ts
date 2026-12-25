import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { decisionOf, evidence } from "../../shared/relationships-core.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readLastContact } from "./contact-evidence.ts";

const { db, setup, cleanup, readerUrl, request } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const outsider = randomUUID();
const lead = randomUUID();
const duplicate = randomUUID();
const isolated = randomUUID();
const outbound = randomUUID();
const firstReply = randomUUID();
const lastReply = randomUUID();
const ambiguous = randomUUID();
const unrecognized = randomUUID();
const unrelated = randomUUID();
const meeting = randomUUID();
const call = randomUUID();
const note = randomUUID();
const dealNote = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage values ('lead', 'new', 'New');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${outsider}', 'person', 'Example Guest'), ('${lead}', 'person', 'Example Lead'),
			('${duplicate}', 'person', 'Example Other Practice'), ('${isolated}', 'person', 'Example Unrelated Party');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${outsider}', 'example-guest', false);
		update party set how_found = 'referral' where id = '${lead}';
		insert into party_role (party_id, role, owner_user_id, stage) values ('${lead}', 'lead', '${joe}', 'new');
		insert into party_email (party_id, address, label) values
			('${joe}', 'joe@example.test', 'work'), ('${dell}', 'dell@example.test', 'work'),
			('${lead}', 'lead@example.test', 'work'), ('${lead}', 'another@example.test', 'work'),
			('${lead}', 'shared@example.test', 'work'), ('${duplicate}', 'shared@example.test', 'work'),
			('${isolated}', 'unrelated@example.test', 'work');
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at, summary) values
			('${outbound}', 'email', '2026-12-01 20:00Z', null),
			('${firstReply}', 'email', '2026-12-02 15:00Z', null),
			('${lastReply}', 'email', '2026-12-04 02:00Z', null),
			('${ambiguous}', 'email', '2026-12-09 12:00Z', null),
			('${unrecognized}', 'email', '2026-12-10 12:00Z', null),
			('${unrelated}', 'email', '2026-12-05 12:00Z', null),
			('${note}', 'note', '2026-12-13 12:00Z', 'Example internal note'),
			('${dealNote}', 'note', '2026-12-13 12:00Z', 'Example deal note');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${outbound}', '<sent@example.test>', 'dell@example.test', 'Example secret subject', 'Example secret body'),
			('${firstReply}', '<reply-one@example.test>', 'shared@example.test', 'Example reply', 'Example private content'),
			('${lastReply}', '<reply-two@example.test>', 'lead@example.test', 'Example reply', 'Example private content'),
			('${ambiguous}', '<shared@example.test>', 'shared@example.test', 'Example shared inbox', ''),
			('${unrecognized}', '<unknown@example.test>', 'unlisted@example.test', 'Example unrelated inbox', ''),
			('${unrelated}', '<guest@example.test>', 'unrelated@example.test', 'Example guest email', '');
		insert into email_recipient (activity_id, position, address, kind) values
			('${outbound}', 0, 'lead@example.test', 'to'),
			('${outbound}', 1, 'another@example.test', 'cc'),
			('${firstReply}', 0, 'dell@example.test', 'to'),
			('${lastReply}', 0, 'dell@example.test', 'to'),
			('${lastReply}', 1, 'joe@example.test', 'cc');
		insert into email_mailbox (activity_id, user_id) values
			('${outbound}', '${dell}'), ('${firstReply}', '${dell}'), ('${lastReply}', '${dell}'),
			('${lastReply}', '${joe}'), ('${ambiguous}', '${dell}'), ('${unrecognized}', '${joe}'),
			('${unrelated}', '${outsider}');
		insert into activity_about (activity_id, party_id) values
			('${firstReply}', '${lead}'), ('${unrelated}', '${isolated}'), ('${note}', '${lead}');
		set local engine.job = '';
		set local engine.user_id = '${dell}';
		insert into activity (id, kind, happened_at, from_party_id, reached) values
			('${call}', 'call', '2026-12-03 20:00Z', '${duplicate}', true),
			('${meeting}', 'meeting', '2026-12-06 20:00Z', null, null);
		insert into activity_about (activity_id, party_id) values
			('${call}', '${duplicate}'), ('${meeting}', '${duplicate}');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const get = (user: "joe" | "dell", path: string) =>
	request({ user }, `relationships/${path}`, { method: "GET" });

test("both partners get byte-identical lead decisions after Dell sends once and receives two replies", async () => {
	const path = `decision?view=intro&node=party:${lead}&context=lead&form=record`;
	const responses = await Promise.all([get("joe", path), get("dell", path)]);
	const bodies = await Promise.all(responses.map((result) => result.text()));
	assert.deepEqual(
		responses.map((result) => result.status),
		[200, 200],
	);
	assert.equal(bodies[0], bodies[1]);
	assert.ok(bodies[0]);
	const decision = decisionOf(recordBody).parse(JSON.parse(bodies[0]));
	assert.equal(decision.body.context, "lead");
	const contact = {
		id: `contact:${lastReply}`,
		kind: "email",
		on: "2026-12-03",
		direction: "from_them",
		partner: "dell",
		count: 3,
	};
	assert.deepEqual(decision.body.contact, contact);
	for (const user of ["joe", "dell"] as const) {
		assert.deepEqual(
			await nextPartnerRead(readerUrl, user, (tx) => readLastContact(tx, lead)),
			contact,
		);
	}
});

test("a filed call and meeting count, while a third-party mailbox does not", async () => {
	for (const user of ["joe", "dell"] as const) {
		const read = (party: string) =>
			nextPartnerRead(readerUrl, user, (tx) => readLastContact(tx, party));
		assert.deepEqual(await read(duplicate), {
			id: `contact:${meeting}`,
			kind: "meeting",
			on: "2026-12-06",
			direction: "together",
			partner: "dell",
			count: 2,
		});
		assert.equal(await read(isolated), null);
	}
});

test("shared evidence names the contact and its provenance without exposing mail content", async () => {
	const retrieve = async (user: "joe" | "dell", activity: string) => {
		const res = await get(user, `evidence/contact:${activity}`);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("cache-control"), "private, no-store");
		return evidence.parse(await res.json());
	};
	const sent = await retrieve("joe", outbound);
	assert.deepEqual(sent, await retrieve("dell", outbound));
	assert.equal(sent.id, `contact:${outbound}`);
	assert.equal(sent.on, "2026-12-01");
	assert.equal(sent.precision, "day");
	assert.equal(sent.trust, "observed");
	assert.equal(sent.partner, "dell");
	assert.equal(sent.disagreement, null);
	assert.deepEqual(sent.corrections, []);
	assert.match(sent.sentence, /Dell sent an email/);
	assert.match(sent.provenance, /Dell.*mailbox/);
	assert.doesNotMatch(JSON.stringify(sent), /example\.test|secret/);
	assert.match((await retrieve("joe", call)).sentence, /Dell.*call/i);
});

test("a note about a party opens its words and never counts as contact", async () => {
	const shown = await get("joe", `evidence/contact:${note}`);
	assert.equal(shown.status, 200);
	assert.deepEqual(evidence.parse(await shown.json()), {
		id: `contact:${note}`,
		sentence: "Example internal note",
		on: "2026-12-13",
		precision: "day",
		trust: "recorded",
		partner: null,
		provenance: "Recorded note",
		disagreement: null,
		corrections: [],
	});
});

test("a guessed evidence ID cannot reveal an ambiguous address match or an unrelated activity", async () => {
	for (const activity of [
		ambiguous,
		unrecognized,
		unrelated,
		dealNote,
		randomUUID(),
	]) {
		const res = await get("joe", `evidence/contact:${activity}`);
		assert.equal(res.status, 404);
		assert.equal((await res.json<{ error: string }>()).error, "not_found");
	}
	assert.equal(
		await nextPartnerRead(readerUrl, "example-guest", (tx) =>
			readLastContact(tx, lead),
		),
		null,
	);
});

test("a partner who wrote an email sent it, whichever mailbox kept it", async () => {
	const practice = randomUUID();
	const copied = randomUUID();
	const both = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${practice}', 'person', 'Example Practice Owner');
		insert into party_email (party_id, address, label) values ('${practice}', 'owner@example.test', 'work');
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at) values
			('${copied}', 'email', '2026-12-11 18:00Z'), ('${both}', 'email', '2026-12-10 18:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${copied}', '<copied@example.test>', 'dell@example.test', 'Example update', ''),
			('${both}', '<both@example.test>', 'joe@example.test', 'Example update', '');
		insert into email_recipient (activity_id, position, address, kind) values
			('${copied}', 0, 'owner@example.test', 'to'), ('${copied}', 1, 'joe@example.test', 'cc'),
			('${both}', 0, 'owner@example.test', 'to'), ('${both}', 1, 'dell@example.test', 'to');
		insert into email_mailbox (activity_id, user_id) values
			('${copied}', '${joe}'), ('${both}', '${joe}'), ('${both}', '${dell}');
		commit;`);
	for (const user of ["joe", "dell"] as const) {
		assert.deepEqual(
			await nextPartnerRead(readerUrl, user, (tx) =>
				readLastContact(tx, practice),
			),
			{
				id: `contact:${copied}`,
				kind: "email",
				on: "2026-12-11",
				direction: "from_us",
				partner: "dell",
				count: 2,
			},
		);
		for (const [activity, sentence, partner] of [
			[copied, "Dell sent an email.", "dell"],
			[both, "Joe sent an email.", "joe"],
		] as const) {
			const shown = await get(user, `evidence/contact:${activity}`);
			assert.partialDeepStrictEqual(evidence.parse(await shown.json()), {
				sentence,
				partner,
				provenance: "Joe's mailbox",
			});
		}
	}
});
