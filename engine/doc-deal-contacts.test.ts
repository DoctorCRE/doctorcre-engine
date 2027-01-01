import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import type { HandledDealContact } from "../shared/doc-handled.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork, finishDocWork } from "./doc-work.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, writerUrl } = doorTest();
const [alex, blair] = [randomUUID(), randomUUID()];
const broker = "jane.roe@brokerage.example";
const says = "I am the listing agent for the property.";
const signature =
	"Jane Roe\nSenior Vice President\nExample Realty\n(202) 555-0143";
async function saveAs(actor: string, run: () => Promise<unknown>) {
	await db.query("begin");
	try {
		await db.query(`set local ${actor}`);
		await run();
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}
const oldSystem = "engine.job = 'old_system'";
const asPartner = (statement: string) =>
	saveAs(`engine.user_id = '${alex}'`, () => db.query(statement));
const asOldSystem = (statement: string) =>
	saveAs(oldSystem, () => db.query(statement));

before(async () => {
	await setup();
	await asOldSystem(`
		insert into role (slug, label) values ('listing_agent', 'Listing agent'), ('attorney', 'Attorney'),
			('client_contact', 'Client contact'), ('client', 'Client'), ('property_owner', 'Landlord side'),
			('landlord_rep', 'Landlord rep'), ('lender', 'Lender'), ('developer', 'Developer') on conflict do nothing;
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example'), ('${blair}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'alex', true), ('${blair}', 'blair', true);
		insert into party_email (party_id, address, label) values
			('${alex}', 'alex@firm.example', 'work'), ('${blair}', 'blair@firm.example', 'work')`);
});
after(cleanup);

type Mail = {
	sender?: string;
	sender_name?: string | null;
	to?: string[];
	cc?: string[];
	body?: string;
	subject?: string;
	owners?: string[];
	deal?: string;
};
let deals = 0;
async function addDeal() {
	const id = randomUUID();
	await asOldSystem(
		`insert into deal (id, name, owner_user_id) values ('${id}', 'Example Deal ${++deals} ${id.slice(0, 8)}', '${alex}')`,
	);
	return id;
}
async function file({
	sender = broker,
	sender_name = "Jane Roe",
	to = ["alex@firm.example"],
	cc = [],
	body = `Good morning,\n\n${says}\n\n${signature}`,
	subject = "Offer",
	owners = [alex],
	deal,
}: Mail = {}) {
	const mail = randomUUID();
	const filed = deal ?? (await addDeal());
	await saveAs(oldSystem, async () => {
		await db.query(
			"insert into activity (id, kind, happened_at) values ($1, 'email', now())",
			[mail],
		);
		await db.query(
			`insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body, authored, history)
		values ($1::uuid, $1::text || '@mail.example', $2, $3, $4, $6, $5, $5, '')`,
			[mail, `thread ${filed}`, sender, sender_name, body, subject],
		);
		await db.query(
			`insert into email_recipient (activity_id, position, address, kind)
		select $1, n - 1, address, kind from unnest($2::text[], $3::text[]) with ordinality r (address, kind, n)`,
			[mail, [...to, ...cc], [...to.map(() => "to"), ...cc.map(() => "cc")]],
		);
		await db.query("insert into email_mailbox select $1, unnest($2::uuid[])", [
			mail,
			owners,
		]);
		await db.query(
			"insert into activity_about (activity_id, deal_id) values ($1, $2)",
			[mail, filed],
		);
	});
	return { mail, deal: filed };
}
type Filed = Awaited<ReturnType<typeof file>>;

async function claim({ mail, deal }: Filed, owner = alex) {
	const event = randomUUID();
	await db.query(
		`insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
		values ($1, $2, 'email_filed', $3, 'activity', $4,
			(select max(id)::text from change where table_name in ('activity', 'email') and coalesce(record->>'id', record->>'activity_id') = $4::uuid::text))`,
		[event, `email_filed:${event}:${deal}`, owner, mail],
	);
	await db.query(
		`insert into doc_work (event_id, owner_user_id, lane, run_ceiling_seconds, spend_ceiling_cents)
		values ($1, $2, 'background', 1200, 25)`,
		[event, owner],
	);
	const claimed = await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
		claimDocWork(tx, owner, "mac"),
	);
	assert.ok("claim_id" in claimed);
	assert.equal(claimed.context.deal_id, deal);
	return claimed;
}
type Claimed = Awaited<ReturnType<typeof claim>>;
const contactFrom = ({ mail }: Filed, fields: object = {}) => ({
	email: broker,
	name: "Jane Roe",
	role: "listing_agent",
	identity: { activity_id: mail, quote: "Jane Roe" },
	role_evidence: { activity_id: mail, quote: says },
	phone: { activity_id: mail, quote: "(202) 555-0143", value: "202-555-0143" },
	company: {
		activity_id: mail,
		quote: "Example Realty",
		value: "Example Realty",
	},
	title: {
		activity_id: mail,
		quote: "Senior Vice President",
		value: "Senior Vice President",
	},
	...fields,
});
async function finish(claimed: Claimed, deal_contacts: object[], owner = alex) {
	const result = await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
		finishDocWork(tx, owner, claimed.claim_id, {
			outcome: "nothing_to_do",
			source_version: claimed.event.source_version,
			deal_contacts,
		}),
	);
	return result as { state?: string; error?: string; dropped?: string[] };
}
const handle = async (filed: Filed, fields?: object) =>
	finish(await claim(filed), [contactFrom(filed, fields)]);
const refused = { dropped: ["deal_contact[0]: invalid_result"] };

const count = async (from: string) =>
	Number(
		(await db.query<{ n: string }>(`select count(*) as n from ${from}`)).rows[0]
			?.n,
	);
const linksOn = async (deal: string) =>
	(
		await db.query<{
			name: string;
			role: string;
			changed_by_job: string | null;
			changed_for_user_id: string | null;
		}>(
			`select p.name, dp.role, dp.changed_by_job, dp.changed_for_user_id
			from deal_party dp join party p on p.id = dp.party_id where dp.deal_id = $1 order by p.name`,
			[deal],
		)
	).rows;
const receiptsOn = (deal: string) =>
	count(`doc_handled_deal_contact where deal_id = '${deal}'`);
const holderOf = async (address = broker) =>
	(
		await db.query<{ id: string }>(
			"select party_id as id from party_email where address = $1 order by party_id",
			[address],
		)
	).rows.map(({ id }) => id);
async function feed(
	deal: string,
	caller = { user: "alex" },
	query = "&deal_contacts=1",
) {
	const [status, body] = await save(
		caller,
		`doc/handled?view=updates&deal_facts=1${query}`,
		{},
		"GET",
	);
	assert.equal(status, 200);
	return (body.items as HandledDealContact[]).find(
		(item) =>
			item.reason === "deal_contact" && item.destination.deal_id === deal,
	);
}
async function undo(
	deal: string,
	key = randomUUID(),
	caller = { user: "alex" },
) {
	const item = await feed(deal);
	assert.ok(item);
	return save(caller, "doc/handled/undo", {
		effect: item.effect,
		idempotency_key: key,
	});
}
// Each test starts with no record of the broker or the firm.
async function forgetBroker() {
	await asOldSystem(`
		update doc_handled_deal_contact set party_id = null, created_company_id = null;
		create temp table gone on commit drop as
			select party_id as id from party_email where address like '%@brokerage.example'
			union select id from party where name in ('Jane Roe', 'Example Realty', 'Example Realty, LLC', 'Sam Poe');
		delete from deal_service_answer where provider_party_id in (select id from gone);
		delete from do_not_contact where party_id in (select id from gone);
		delete from deal_party where party_id in (select id from gone);
		delete from party_company where person_id in (select id from gone) or company_id in (select id from gone);
		delete from party_email where party_id in (select id from gone);
		delete from party_phone where party_id in (select id from gone);
		delete from party where id in (select id from gone);`);
}
beforeEach(forgetBroker);

test("a filed email that proves an unknown listing agent creates, links and explains the contact", async () => {
	const filed = await file();
	const claimed = await claim(filed);
	assert.deepEqual(claimed.context.deal_contact_review, {
		source_activity_id: filed.mail,
		roles: [
			"attorney",
			"client_contact",
			"developer",
			"landlord_rep",
			"lender",
			"listing_agent",
			"property_owner",
		],
		candidates: [{ email: broker, name: "Jane Roe" }],
	});
	assert.partialDeepStrictEqual(await finish(claimed, [contactFrom(filed)]), {
		state: "nothing_to_do",
		dropped: [],
	});
	assert.deepEqual(await linksOn(filed.deal), [
		{
			name: "Jane Roe",
			role: "listing_agent",
			changed_by_job: "doc_work",
			changed_for_user_id: null,
		},
	]);
	const { rows } = await db.query(
		`select e.label, e.is_primary, ph.number, pc.title, c.name as company,
			exists (select from party_role where party_id = e.party_id) as has_role
		from party_email e join party_phone ph using (party_id) join party_company pc on pc.person_id = e.party_id
		join party c on c.id = pc.company_id where e.address = $1`,
		[broker],
	);
	assert.deepEqual(rows, [
		{
			label: "work",
			is_primary: true,
			number: "+12025550143",
			title: "Senior Vice President",
			company: "Example Realty",
			has_role: false,
		},
	]);
	assert.partialDeepStrictEqual(await feed(filed.deal), {
		subject: "Created and linked Jane Roe as listing agent",
		contact_name: "Jane Roe",
		role: "listing_agent",
		created: true,
		evidence_summary: says,
		remains: [],
		source: {
			activity_id: filed.mail,
			href: `/doc-chats?email=${filed.mail}`,
		},
		state: "applied",
	});
	assert.equal(await feed(filed.deal, { user: "blair" }), undefined);
	// App tabs before #4449 cannot key the row.
	assert.equal(await feed(filed.deal, { user: "alex" }, ""), undefined);
	assert.equal(
		(
			await save(
				{ user: "alex" },
				"doc/handled?view=updates&deal_contacts=yes",
				{},
				"GET",
			)
		)[0],
		400,
	);
});

test("the one exact holder of the address is linked and left as they were", async () => {
	const known = randomUUID();
	await asOldSystem(`insert into party (id, kind, name) values ('${known}', 'person', 'Dr. Jane A. Roe');
		insert into party_email (party_id, address, label, is_primary) values ('${known}', '${broker}', 'work', true)`);
	const filed = await file();
	assert.deepEqual((await handle(filed)).dropped, []);
	assert.deepEqual(await holderOf(), [known]);
	assert.equal(await count(`party_phone where party_id = '${known}'`), 0);
	assert.equal(await count("party where name = 'Example Realty'"), 0);
	assert.partialDeepStrictEqual(await feed(filed.deal), {
		subject: "Linked existing contact Dr. Jane A. Roe as listing agent",
		created: false,
	});

	// Already on the deal in that role: nothing more to do, and no longer a candidate.
	const again = await file({ deal: filed.deal });
	const claimed = await claim(again);
	assert.equal(claimed.context.deal_contact_review, undefined);
	assert.deepEqual((await finish(claimed, [contactFrom(again)])).dropped, []);
	assert.equal(await receiptsOn(filed.deal), 1);
	const asAttorney = await file({
		deal: filed.deal,
		body: `I am the attorney for the seller.\n\n${signature}`,
	});
	assert.partialDeepStrictEqual(
		await handle(asAttorney, {
			role: "attorney",
			role_evidence: {
				activity_id: asAttorney.mail,
				quote: "I am the attorney for the seller.",
			},
		}),
		refused,
	);

	assert.equal((await undo(filed.deal))[0], 200);
	assert.deepEqual(await linksOn(filed.deal), []);
	assert.deepEqual(await holderOf(), [known]);
	assert.partialDeepStrictEqual(await feed(filed.deal), {
		state: "undone",
		remains: ["Dr. Jane A. Roe"],
	});
});

for (const [why, mail, fields] of [
	[
		"a shared office inbox",
		{ sender: "leasing@brokerage.example" },
		{ email: "leasing@brokerage.example" },
	],
	[
		"an automated sender",
		{ sender: "noreply@brokerage.example" },
		{ email: "noreply@brokerage.example" },
	],
	[
		"a copied colleague",
		{
			sender: "sam.poe@brokerage.example",
			sender_name: "Sam Poe",
			cc: [broker],
			body: `Jane Roe is the listing agent for the property.\n\nSam Poe\nCopied: Jane Roe ${broker}`,
		},
		{},
	],
	[
		"a partner's colleague",
		{ sender: "casey@firm.example" },
		{ email: "casey@firm.example" },
	],
	["a list that names no partner", { to: ["undisclosed@list.example"] }, {}],
	[
		"a signature title alone",
		{ body: `Thanks.\n\nJane Roe\nListing Agent` },
		{
			role_evidence: "Listing Agent",
		},
	],
	[
		"a signature for someone else",
		{ body: `${says}\n\nSam Poe\nExample Realty` },
		{ name: "Sam Poe", identity: "Sam Poe" },
	],
	[
		"an automatic reply",
		{ body: `I am currently out of the office. ${says}\n\n${signature}` },
		{},
	],
] as const)
	test(`${why} is left for review`, async () => {
		const filed = await file({
			...mail,
			to: "to" in mail ? [...mail.to] : ["alex@firm.example"],
			cc: "cc" in mail ? [...mail.cc] : [],
		});
		const quoted = (quote: string) => ({ activity_id: filed.mail, quote });
		const { role_evidence, identity, ...rest } = {
			role_evidence: says,
			identity: "Jane Roe",
			...fields,
		};
		const parties = await count("party");
		assert.partialDeepStrictEqual(
			await handle(filed, {
				...rest,
				role_evidence: quoted(role_evidence),
				identity: quoted(identity),
			}),
			refused,
		);
		assert.deepEqual(await linksOn(filed.deal), []);
		assert.equal(await count("party"), parties);
		assert.equal(await receiptsOn(filed.deal), 0);
	});

for (const [why, records] of [
	[
		"two people hold the address",
		[
			["person", "Jane Roe", broker],
			["person", "Sam Poe", broker],
		],
	],
	[
		"the address belongs to a differently named person",
		[["person", "Sam Poe", broker]],
	],
	["the address belongs to a company", [["company", "Jane Roe", broker]]],
	[
		"someone of the same name has another address",
		[["person", "Ms. Jane B. Roe", "other@brokerage.example"]],
	],
	[
		"someone of the same name is stored last name first",
		[["person", "Roe, Jane", "other@brokerage.example"]],
	],
] as const)
	test(`nothing is linked or added when ${why}`, async () => {
		for (const [kind, name, address] of records) {
			const id = randomUUID();
			await asOldSystem(`insert into party (id, kind, name) values ('${id}', '${kind}', '${name}');
				insert into party_email (party_id, address, label) values ('${id}', '${address}', 'work')`);
		}
		const filed = await file();
		const parties = await count("party");
		assert.partialDeepStrictEqual(await handle(filed), refused);
		assert.deepEqual(await linksOn(filed.deal), []);
		assert.equal(await count("party"), parties);
	});

test("the action takes no deal or stored contact chosen by the model", async () => {
	await forgetBroker();
	const filed = await file();
	const elsewhere = await addDeal();
	const claimed = await claim(filed);
	assert.deepEqual(
		(
			await finish(claimed, [
				contactFrom(filed, { deal_id: elsewhere }),
				contactFrom(filed, { party_id: alex }),
				contactFrom(filed, { role: "client" }),
			])
		).dropped,
		[0, 1, 2].map((n) => `deal_contact[${n}]: invalid_result`),
	);
	assert.deepEqual(
		[...(await linksOn(filed.deal)), ...(await linksOn(elsewhere))],
		[],
	);
});

test("a partner's own email links its recipient, and never a copied one", async () => {
	const body = `Jane Roe,\n\nYou are the listing agent for the property, so our offer is attached.\n\nAlex`;
	const quote =
		"You are the listing agent for the property, so our offer is attached.";
	const sent = {
		sender: "alex@firm.example",
		sender_name: "Alex Example",
		body,
	};
	const named = "Jane Roe is the listing agent for the property.";
	const copied = await file({
		...sent,
		body: `${named}\n\nJane Roe ${broker} is copied.`,
		to: ["someone@client.example"],
		cc: [broker],
	});
	const proof = ({ mail }: Filed, quote: string) => ({
		role_evidence: { activity_id: mail, quote },
	});
	assert.partialDeepStrictEqual(
		await handle(copied, proof(copied, named)),
		refused,
	);
	const filed = await file({ ...sent, to: [broker] });
	assert.deepEqual((await handle(filed, proof(filed, quote))).dropped, []);
	// A phone or workplace comes only from the person's own words.
	const [id] = await holderOf();
	assert.equal(await count(`party_phone where party_id = '${id}'`), 0);
	assert.equal(await count(`party_company where person_id = '${id}'`), 0);
});

test("a claim whose filing changed adds nobody", async () => {
	const filed = await file();
	const claimed = await claim(filed);
	const moved = await addDeal();
	await asPartner(`insert into activity_about (activity_id, deal_id) values ('${filed.mail}', '${moved}');
		delete from activity_about where activity_id = '${filed.mail}' and deal_id = '${filed.deal}'`);
	const result = await finish(claimed, [contactFrom(filed)]);
	assert.ok(
		result.error === "stale_source" || result.dropped?.length === 1,
		JSON.stringify(result),
	);
	assert.deepEqual(await linksOn(moved), []);
	assert.deepEqual(await linksOn(filed.deal), []);
	assert.deepEqual(await holderOf(), []);
});

/** Starts each save only once the one before it has finished or is waiting on a lock, all while `held` is uncommitted. */
async function against<T>(
	actor: string,
	held: string,
	...saves: (() => Promise<T>)[]
) {
	const started: Promise<T>[] = [];
	await saveAs(actor, async () => {
		await db.query(held);
		let settled = 0;
		for (const save of saves) {
			const run = save();
			started.push(run);
			const done = () => settled++;
			run.then(done, done);
			const waiting = async () =>
				Number(
					(
						await db.query<{ n: string }>(
							`select count(distinct w.pid) as n from pg_locks w join pg_locks here on here.pid = w.pid
							where not w.granted and here.database = (select oid from pg_database where datname = current_database())`,
						)
					).rows[0]?.n,
				);
			while (settled + (await waiting()) < started.length) {}
		}
	});
	return Promise.all(started);
}
const partner = `engine.user_id = '${alex}'`;

test("a filing that is being moved is settled before anyone is added", async () => {
	const filed = await file();
	const claimed = await claim(filed);
	const moved = await addDeal();
	const [result] = await against(
		partner,
		`select pg_advisory_xact_lock(hashtextextended('email ' || message_id, 0)) from email where activity_id = '${filed.mail}';
		insert into activity_about (activity_id, deal_id) values ('${filed.mail}', '${moved}');
		delete from activity_about where activity_id = '${filed.mail}' and deal_id = '${filed.deal}'`,
		() => finish(claimed, [contactFrom(filed)]),
	);
	assert.partialDeepStrictEqual(result, refused);
	assert.deepEqual(await holderOf(), []);
});

for (const [why, held] of [
	["renaming", "update party set name = 'Sam Poe' where id = $id"],
	[
		"correcting",
		"update party set name = 'Sam Poe' where id = $id; delete from party_email where party_id = $id",
	],
	["re-addressing", "delete from party_email where party_id = $id"],
] as const)
	test(`a holder a partner is ${why} is not linked`, async () => {
		const known = randomUUID();
		await asOldSystem(`insert into party (id, kind, name) values ('${known}', 'person', 'Jane Roe');
		insert into party_email (party_id, address, label, is_primary) values ('${known}', '${broker}', 'work', true)`);
		const filed = await file();
		const claimed = await claim(filed);
		const [result] = await against(
			partner,
			`select from party where id = $id for update; ${held}`.replaceAll(
				"$id",
				`'${known}'`,
			),
			() => finish(claimed, [contactFrom(filed)]),
		);
		assert.partialDeepStrictEqual(result, refused);
		assert.deepEqual(await linksOn(filed.deal), []);
	});

for (const [why, other, people, firms] of [
	[
		"two spellings of one name leave one person",
		{ email: "jroe@brokerage.example", name: "Jane A. Roe" },
		1,
		1,
	],
	[
		"two spellings of one firm leave one company",
		{
			email: "sam.poe@brokerage.example",
			name: "Sam Poe",
			firm: "Example Realty, LLC",
		},
		2,
		1,
	],
] as const)
	test(`${why} when two workers save at once`, async () => {
		const firm = "firm" in other ? other.firm : "Example Realty";
		const first = await file();
		const second = await file({
			sender: other.email,
			sender_name: other.name,
			to: ["blair@firm.example"],
			owners: [blair],
			body: `${says}\n\n${other.name}\n${firm}`,
		});
		const claims = [
			await claim(first, alex),
			await claim(second, blair),
		] as const;
		await against(
			oldSystem,
			`select from deal where id = '${first.deal}' for update`,
			() => finish(claims[0], [contactFrom(first)], alex),
			() =>
				finish(
					claims[1],
					[
						contactFrom(second, {
							email: other.email,
							name: other.name,
							identity: { activity_id: second.mail, quote: other.name },
							company: { activity_id: second.mail, quote: firm, value: firm },
							phone: undefined,
							title: undefined,
						}),
					],
					blair,
				),
		);
		assert.equal(
			await count("party_email where address::text like '%@brokerage.example'"),
			people,
		);
		assert.equal(
			await count(
				"party where kind = 'company' and name like 'Example Realty%'",
			),
			firms,
		);
	});

test("a second sender who claims the role, and another deal named first, leave the filing for review", async () => {
	const first = await file();
	await file({
		deal: first.deal,
		sender: "sam.poe@brokerage.example",
		sender_name: "Sam Poe",
		body: "I am the sole listing agent for the property.\n\nSam Poe",
	});
	assert.partialDeepStrictEqual(await handle(first), refused);

	const elsewhere = await addDeal();
	await asOldSystem(`with site as (insert into property (address) values ('742 Fable Road') returning id)
		insert into deal_property (deal_id, property_id) select '${elsewhere}', id from site`);
	for (const mail of [
		{ body: `Regarding 742 Fable Road.\n\n${says}\n\n${signature}` },
		{ subject: "742 Fable Road" },
	]) {
		const filed = await file(mail);
		assert.partialDeepStrictEqual(await handle(filed), refused);
		assert.deepEqual(await linksOn(filed.deal), []);
	}
});

test("two roles proposed for one person leave both for review", async () => {
	const legal = "I am the attorney for the seller.";
	const filed = await file({ body: `${says}\n\n${signature}` });
	const claimed = await claim(filed);
	assert.deepEqual(
		(
			await finish(claimed, [
				contactFrom(filed),
				contactFrom(filed, {
					role: "attorney",
					role_evidence: { activity_id: filed.mail, quote: legal },
				}),
			])
		).dropped,
		[0, 1].map((n) => `deal_contact[${n}]: invalid_result`),
	);
	assert.deepEqual(await linksOn(filed.deal), []);
});

test("a deal that is no longer open gets no contact from generic words", async () => {
	const filed = await file();
	const claimed = await claim(filed);
	await asOldSystem(
		`insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${filed.deal}', 'closed', now())`,
	);
	const result = await finish(claimed, [contactFrom(filed)]);
	assert.ok(
		result.error === "stale_source" || result.dropped?.length === 1,
		JSON.stringify(result),
	);
	assert.deepEqual(await linksOn(filed.deal), []);
});

for (const [role, label, proof] of [
	["property_owner", "landlord side", "I am the landlord of the property."],
	[
		"landlord_rep",
		"landlord rep",
		"I am the landlord's representative for the property.",
	],
] as const)
	test(`a landlord email links the seeded ${role} role`, async () => {
		const filed = await file({ body: `${proof}\n\n${signature}` });
		const result = await handle(filed, {
			role,
			role_evidence: { activity_id: filed.mail, quote: proof },
		});
		assert.deepEqual(result.dropped, []);
		assert.partialDeepStrictEqual(await linksOn(filed.deal), [{ role }]);
		assert.partialDeepStrictEqual(await feed(filed.deal), {
			subject: `Created and linked Jane Roe as ${label}`,
			role,
		});
	});

for (const shared of [true, false])
	test(`two workers on ${shared ? "the same email" : "two emails from one person"} leave one contact, one link and one receipt`, async () => {
		const both = {
			to: ["alex@firm.example", "blair@firm.example"],
			owners: [alex, blair],
		};
		const first = await file(both);
		const second = shared ? first : await file({ ...both, deal: first.deal });
		const claims = [
			await claim(first, alex),
			await claim(second, blair),
		] as const;
		const results = await Promise.all([
			finish(claims[0], [contactFrom(first)], alex),
			finish(claims[1], [contactFrom(second)], blair),
		]);
		assert.deepEqual(
			results.map(({ dropped }) => dropped),
			[[], []],
		);
		assert.equal((await holderOf()).length, 1);
		assert.equal((await linksOn(first.deal)).length, 1);
		assert.equal(await receiptsOn(first.deal), 1);
		assert.equal(await count("party where name = 'Example Realty'"), 1);
	});

test("a failed link leaves no half-made contact behind", async () => {
	const filed = await file();
	const claimed = await claim(filed);
	await db.query(
		"alter table deal_party add constraint broken check (role <> 'listing_agent') not valid",
	);
	try {
		assert.partialDeepStrictEqual(
			await finish(claimed, [contactFrom(filed)]),
			refused,
		);
	} finally {
		await db.query("alter table deal_party drop constraint broken");
	}
	assert.deepEqual(await holderOf(), []);
	assert.equal(await count("party where name = 'Example Realty'"), 0);
});

test("one firm by that name is reused, several are left alone, and a known phone is not copied", async () => {
	const [firm, taken] = [randomUUID(), randomUUID()];
	await asOldSystem(`insert into party (id, kind, name) values ('${firm}', 'company', 'Example Realty, LLC'), ('${taken}', 'person', 'Sam Poe');
		insert into party_phone (party_id, number, label) values ('${taken}', '+12025550143', 'work')`);
	const filed = await file();
	assert.deepEqual((await handle(filed)).dropped, []);
	const [id] = await holderOf();
	assert.equal(
		await count(
			`party_company where person_id = '${id}' and company_id = '${firm}'`,
		),
		1,
	);
	assert.equal(await count(`party_phone where party_id = '${id}'`), 0);
	assert.equal((await undo(filed.deal))[0], 200);
	assert.deepEqual(await holderOf(), []);
	assert.equal(await count(`party where id = '${firm}'`), 1);
	assert.deepEqual((await feed(filed.deal))?.remains, []);

	await asOldSystem(
		"insert into party (kind, name) values ('company', 'Example Realty')",
	);
	const next = await file();
	assert.deepEqual((await handle(next)).dropped, []);
	assert.equal(
		await count(`party_company where person_id = '${(await holderOf())[0]}'`),
		0,
	);
});

test("Undo removes only what Doc added, once, and Doc does not add it again", async () => {
	const filed = await file();
	await handle(filed);
	const item = await feed(filed.deal);
	assert.equal(
		(await undo(filed.deal, randomUUID(), { user: "blair" }))[0],
		404,
	);
	const key = randomUUID();
	const done = [200, { effect: item?.effect, state: "undone" }];
	for (const response of await Promise.all([
		undo(filed.deal, key),
		undo(filed.deal),
	]))
		assert.deepEqual(response, done);
	assert.deepEqual(await undo(filed.deal, key), [
		200,
		{ effect: item?.effect, state: "undone", replayed: true },
	]);
	assert.deepEqual(await linksOn(filed.deal), []);
	assert.deepEqual(await holderOf(), []);
	assert.equal(
		await count("party where name in ('Jane Roe', 'Example Realty')"),
		0,
	);
	assert.partialDeepStrictEqual(await feed(filed.deal), {
		state: "undone",
		remains: [],
	});
	assert.equal(
		await count(
			`doc_preference_signal where source_action_id = 'undo_deal_contact/${item?.effect.id}'`,
		),
		1,
	);
	// The filing keeps its own Undo.
	assert.equal(
		await count(
			`activity_about where activity_id = '${filed.mail}' and deal_id = '${filed.deal}'`,
		),
		1,
	);

	assert.partialDeepStrictEqual(
		await handle(await file({ deal: filed.deal })),
		refused,
	);
	assert.deepEqual(await holderOf(), []);
	const elsewhere = await file();
	assert.deepEqual((await handle(elsewhere)).dropped, []);
});

for (const [why, change, remains] of [
	[
		"renamed",
		(id: string) => `update party set city = 'Example Town' where id = '${id}'`,
		["Jane Roe", "Example Realty"],
	],
	[
		"given another phone",
		(id: string) =>
			`insert into party_phone (party_id, number, label) values ('${id}', '+12025550177', 'mobile')`,
		["Jane Roe", "Example Realty"],
	],
	[
		"stripped of a phone",
		(id: string) => `delete from party_phone where party_id = '${id}'`,
		["Jane Roe", "Example Realty"],
	],
	[
		"relabelled",
		(id: string) =>
			`update party_email set label = 'personal' where party_id = '${id}'`,
		["Jane Roe", "Example Realty"],
	],
	[
		"kept off outreach",
		(id: string) =>
			`insert into do_not_contact (party_id, reason) values ('${id}', 'Asked us to stop')`,
		["Jane Roe", "Example Realty"],
	],
] as const)
	test(`Undo keeps a contact a partner has ${why} and says so`, async () => {
		const filed = await file();
		await handle(filed);
		const [id] = await holderOf();
		assert.ok(id);
		await asPartner(change(id));
		assert.equal((await undo(filed.deal))[0], 200);
		assert.deepEqual(await linksOn(filed.deal), []);
		assert.deepEqual(await holderOf(), [id]);
		assert.partialDeepStrictEqual(await feed(filed.deal), {
			state: "undone",
			remains,
		});
	});

test("Undo keeps a contact on another deal and a firm with other people", async () => {
	const filed = await file();
	await handle(filed);
	const [id] = await holderOf();
	const second = await addDeal();
	await asPartner(
		`insert into deal_party (deal_id, party_id, role) values ('${second}', '${id}', 'attorney')`,
	);
	assert.equal((await undo(filed.deal))[0], 200);
	assert.deepEqual(await holderOf(), [id]);
	assert.equal((await linksOn(second)).length, 1);

	await forgetBroker();
	const next = await file();
	await handle(next);
	await asPartner(`with sam as (insert into party (kind, name) values ('person', 'Sam Poe') returning id)
		insert into party_company (person_id, company_id) select sam.id, firm.id from sam, party firm where firm.name = 'Example Realty'`);
	assert.equal((await undo(next.deal))[0], 200);
	assert.deepEqual(await holderOf(), []);
	assert.deepEqual((await feed(next.deal))?.remains, ["Example Realty"]);
});

test("Undo refuses a link a partner recreated or a record depends on", async () => {
	const filed = await file();
	await handle(filed);
	const [id] = await holderOf();
	await asPartner(`delete from deal_party where deal_id = '${filed.deal}';
		insert into deal_party (deal_id, party_id, role) values ('${filed.deal}', '${id}', 'listing_agent')`);
	assert.partialDeepStrictEqual(await feed(filed.deal), { state: "changed" });
	assert.partialDeepStrictEqual(await undo(filed.deal), [
		409,
		{ error: "version_conflict" },
	]);
	assert.equal((await linksOn(filed.deal)).length, 1);

	await forgetBroker();
	const body = `I am the attorney for the seller.\n\n${signature}`;
	const legal = await file({ body });
	await handle(legal, {
		role: "attorney",
		role_evidence: {
			activity_id: legal.mail,
			quote: "I am the attorney for the seller.",
		},
	});
	const [attorney] = await holderOf();
	// Its own rule would empty the provider when the link goes, which would lose the client's answer.
	await asPartner(`insert into deal_service_answer (deal_id, service, client_party_id, answer, provider_party_id, answered_on)
		values ('${legal.deal}', 'attorney', '${blair}', 'has_own', '${attorney}', current_date)`);
	assert.partialDeepStrictEqual(await undo(legal.deal), [
		409,
		{ error: "version_conflict" },
	]);
	assert.equal((await linksOn(legal.deal)).length, 1);
	assert.equal(
		await count(`deal_service_answer where provider_party_id = '${attorney}'`),
		1,
	);
});

for (const [why, held] of [
	["removed", "delete from deal_party where deal_id = $deal"],
	[
		"replaced",
		`delete from deal_party where deal_id = $deal;
		insert into deal_party (deal_id, party_id, role) values ($deal, $id, 'listing_agent')`,
	],
] as const)
	test(`Undo refuses a link a partner has just ${why}, and keeps the contact`, async () => {
		const filed = await file();
		await handle(filed);
		const [id] = await holderOf();
		const [result] = await against(
			partner,
			held.replaceAll("$deal", `'${filed.deal}'`).replaceAll("$id", `'${id}'`),
			() => undo(filed.deal),
		);
		assert.partialDeepStrictEqual(result, [409, { error: "version_conflict" }]);
		assert.deepEqual(await holderOf(), [id]);
	});

for (const [why, held] of [
	["relabelling", "update party_email set label = 'personal'"],
	["removing a phone from", "delete from party_phone"],
	["retitling", "update party_company set title = 'Partner'"],
] as const)
	test(`Undo keeps a contact a partner is ${why} at that moment`, async () => {
		const filed = await file();
		await handle(filed);
		const [id] = await holderOf();
		const key = why === "retitling" ? "person_id" : "party_id";
		const [result] = await against(
			partner,
			`${held} where ${key} = '${id}'`,
			() => undo(filed.deal),
		);
		assert.equal(result?.[0], 200);
		assert.deepEqual(await linksOn(filed.deal), []);
		assert.deepEqual(await holderOf(), [id]);
	});

test("a contact a partner took off the deal is not put back", async () => {
	const filed = await file();
	await handle(filed);
	await asPartner(`delete from deal_party where deal_id = '${filed.deal}'`);
	assert.partialDeepStrictEqual(
		await handle(await file({ deal: filed.deal })),
		refused,
	);
	assert.deepEqual(await linksOn(filed.deal), []);
});

test("only unattended Doc work writes a receipt, and only its owner undoes it", async () => {
	const filed = await file();
	await handle(filed);
	const item = await feed(filed.deal);
	await assert.rejects(
		docLinkOwnerTransaction(writerUrl, alex, (tx) =>
			tx
				.insertInto("doc_handled_deal_contact")
				.columns(["deal_id"])
				.expression((eb) =>
					eb.selectFrom("deal").select("id").where("id", "=", filed.deal),
				)
				.execute(),
		),
		{ code: "42501" },
	);
	await assert.rejects(
		db.query(`select undo_doc_handled_deal_contact('${item?.effect.id}')`),
		{ code: "42501" },
	);
});

test("add-doc-acts-deal-contacts.sql replays cleanly twice with zero drift vs schema/next.sql", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query("set search_path = pg_catalog");
	const functions = [
		"doc_work_insert_stands",
		"doc_handled_deal_contact_state",
		"row_is_referenced",
		"undo_doc_handled_deal_contact",
	];
	const describe = async () => ({
		catalog: (await readOntologyCatalog(legacy.db)).filter(
			({ object }) =>
				object.startsWith("next.doc_handled_deal_contact") ||
				object === "next.doc_preference_signal",
		),
		indexes: (
			await legacy.db.query(
				"select indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_handled_deal_contact' order by indexname",
			)
		).rows,
		functions: (
			await legacy.db.query(
				`select proname, pg_get_functiondef(p.oid) as definition, prosecdef, proconfig,
					array(select r || ':' || has_function_privilege(r, p.oid, 'execute') from unnest(array['public', 'engine', 'engine_reader']) r) as may_run
				from pg_proc p where p.pronamespace = 'next'::regnamespace and proname = any($1) order by proname`,
				[functions],
			)
		).rows,
	});
	const shipped = await describe();
	assert.equal(shipped.functions.length, functions.length);
	assert.deepEqual(
		shipped.functions.map(({ proname, may_run }) => [proname, may_run]),
		[
			[
				"doc_handled_deal_contact_state",
				["public:false", "engine:true", "engine_reader:true"],
			],
			[
				"doc_work_insert_stands",
				["public:false", "engine:true", "engine_reader:true"],
			],
			[
				"row_is_referenced",
				["public:false", "engine:false", "engine_reader:false"],
			],
			[
				"undo_doc_handled_deal_contact",
				["public:false", "engine:true", "engine_reader:false"],
			],
		],
	);
	await legacy.db.query(`
		drop function next.undo_doc_handled_deal_contact(uuid), next.row_is_referenced(regclass, jsonb, regclass[]),
			next.doc_handled_deal_contact_state(next.doc_handled_deal_contact), next.doc_work_insert_stands(text, jsonb, timestamptz);
		drop table next.doc_handled_deal_contact;
	`);
	await legacy.db.query(await readSchema("add-doc-acts-deal-facts.sql"));
	const migration = await readSchema("add-doc-acts-deal-contacts.sql");
	await legacy.db.query(migration);
	assert.deepEqual(await describe(), shipped, "first application");
	await legacy.db.query(migration);
	assert.deepEqual(await describe(), shipped, "second application");
});
