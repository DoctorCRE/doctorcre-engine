import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import type { Intro } from "../../shared/vendor-focus.ts";
import { mailRevision } from "../activity/mail-task.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import {
	introPairKey,
	readFocusIntroductions,
	resolveFocusIntroduction,
	scoreIntroduction,
} from "./focus-introductions.ts";

const id = (n: number) =>
	`30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const other = id(2);
const now = new Date("2026-12-15T14:00:00Z");
const market = id(3);
const territory = id(4);

async function scenario(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const seed = (query: string) => door.db.query(query);
	await seed(`
		set engine.user_id = '${owner}';
		insert into party (id,kind,name) values ('${owner}','person','One Example'), ('${other}','person','Two Example');
		insert into app_user (id,slug,is_account_partner) values ('${owner}','joe',true), ('${other}','dell',true);
		insert into party_email (party_id,address,label) values ('${owner}','one@example.test','work');
		insert into role (slug,label) values ('vendor','Vendor'),('client','Client'),('client_contact','Client contact'),('agent','Agent');
		insert into role (slug,label,category_of) select service, initcap(service),'vendor'
			from unnest(array['architect','contractor','lender','title','attorney','inspector','consultant']) service;
		insert into how_found (slug,label) values ('example','Example');
		insert into market (id,name) values ('${market}','Lantern');
		insert into market_county (market_id,county_fips) values ('${market}','01001');
		insert into territory (id,name) values ('${territory}','Lantern'), ('${id(5)}','Bay');
		insert into territory_piece (territory_id,market_id) values ('${territory}','${market}');
		insert into deal_kind (slug,label) values ('purchase','Purchase'),('lease','Lease');
		insert into phase (slug,label) select p,p from unnest(array['research','Research','legal','closed','pending','negotiation','due_diligence','site_selection','closing']) p;
	`);
	const read = <T>(work: (tx: Transaction<DB>) => Promise<T>, actor = owner) =>
		nextTransaction(door.writerUrl, "job", async (tx) => {
			await sql`select set_config('engine.user_id', ${actor}, true)`.execute(
				tx,
			);
			return work(tx);
		});
	const list = (
		options: Parameters<typeof readFocusIntroductions>[3] = {},
		actor = owner,
	) => read((tx) => readFocusIntroductions(tx, actor, now, options), actor);
	const page = async (
		options: Parameters<typeof readFocusIntroductions>[3] = {},
		actor = owner,
	) => {
		const result = await list(options, actor);
		assert.ok("items" in result);
		return result;
	};
	const first = async (actor = owner) => {
		const [item] = (await page({}, actor)).items;
		assert.ok(item);
		return item;
	};
	const draft = (target: Intro, excludedPairs?: ReadonlySet<string>) =>
		read((tx) =>
			resolveFocusIntroduction(tx, owner, now, target, excludedPairs),
		);
	const omit = async (target: Intro) => {
		assert.deepEqual(await page(), { items: [], next: null });
		assert.deepEqual(await draft(target), { state: "changed" });
	};
	return { seed, read, list, page, first, draft, omit, save: door.save };
}

function person(n: number) {
	return `
		insert into party (id,kind,name,how_found) values ('${id(n)}','person','Pat Example ${n}','example');
		insert into party_email (party_id,address,label) values ('${id(n)}','pat${n}@example.test','work');`;
}
function vendor(n: number, service: string, level = 2) {
	return `${person(n + 1)}
		insert into party (id,kind,name) values ('${id(n)}','company','Firm ${n}');
		insert into party_company (person_id,company_id) values ('${id(n + 1)}','${id(n)}');
		insert into party_role (party_id,role,owner_user_id,relationship_level,refers_business)
			values ('${id(n)}','vendor','${owner}',${level},true);
		insert into party_role (party_id,role) values ('${id(n)}','${service}');
		insert into party_territory (party_id,territory_id) values ('${id(n)}','${territory}');
		insert into activity (id,kind,happened_at,summary) values ('${id(n + 2)}','call','2026-09-16T16:00Z','Private notes');
		insert into activity_about (activity_id,party_id) values ('${id(n + 2)}','${id(n + 1)}');`;
}
const profile = (n: number) => `
	insert into party_role (party_id,role) values ('${id(n)}','client');
	insert into client (party_id,owner_user_id) values ('${id(n)}','${owner}');`;
function deal(
	n: number,
	client: number,
	phase = "Research",
	kind = "purchase",
) {
	return `
		insert into deal (id,name,kind,owner_user_id,market_id) values ('${id(n)}','Private project ${n}','${kind}','${owner}','${market}');
		insert into deal_party (deal_id,party_id,role) values ('${id(n)}','${id(client)}','client');
		insert into deal_phase_change (deal_id,phase,happened_at) values ('${id(n)}','${phase}','2026-08-01');`;
}
const practice = person(90) + profile(90) + deal(91, 90);
const lender = vendor(10, "lender");
const match = `
	insert into client_vertical (party_id,vertical) values ('${id(90)}','Dental');
	insert into vendor_vertical (party_id,vertical) values ('${id(10)}','dENTal');`;
const pair = vendor(20, "architect") + vendor(30, "contractor");

for (const reversed of [false, true]) {
	test(`client 75 and vendor 70 rank together with reversed input ${reversed}`, async (t) => {
		const { seed, page, draft } = await scenario(t);
		const vendors = [
			lender,
			vendor(reversed ? 30 : 20, "architect"),
			vendor(reversed ? 20 : 30, "contractor"),
		];
		await seed(
			(reversed ? vendors.reverse() : vendors).join("") + practice + match,
		);
		assert.equal(
			scoreIntroduction({
				kind: "client",
				level: 2,
				matched: true,
				recent: true,
				dueSoon: false,
			}),
			75,
		);
		assert.equal(
			scoreIntroduction({
				kind: "vendor",
				level: 2,
				matched: false,
				recent: true,
				peerRecent: true,
				bothRefer: true,
			}),
			70,
		);
		const { items, next } = await page();
		assert.equal(next, null);
		assert.equal(items.length, 2);
		const [client, peer] = items;
		assert.ok(client && peer);
		assert.deepEqual(client.why, {
			kind: "client",
			phase: "Research",
			need: "Lender and financing pre-work",
			market: { id: market, name: "Lantern" },
			service: { slug: "lender", label: "Lender" },
		});
		assert.deepEqual(client.target.peer, {
			kind: "client",
			id: id(90),
			contact_id: id(90),
			deal_id: id(91),
			todo: "financing_prework",
		});
		assert.deepEqual(
			client.source_links.map((s) => s.href),
			[`/vendors?record=${id(10)}`, `/deals?deal=${id(91)}`],
		);
		assert.deepEqual(peer.why, {
			kind: "vendor",
			services: [
				{ slug: "architect", label: "Architect" },
				{ slug: "contractor", label: "Contractor" },
			],
			territory: { id: territory, name: "Lantern" },
			both_refer: true,
		});
		assert.doesNotMatch(JSON.stringify(items), /score|@example|Private notes/i);
		for (const item of items) {
			const result = await draft(item.target);
			assert.equal(result.state, "ready");
			if (result.state !== "ready") return;
			assert.deepEqual(result.item, item);
			assert.deepEqual(
				result.draft.to,
				item.people.map((p) => ({
					contact_id: p.contact_id,
					name: p.contact_name,
					email: `pat${Number(p.contact_id.slice(-4))}@example.test`,
				})),
			);
			assert.match(result.draft.body, /Lantern/);
			assert.match(
				result.draft.body,
				item === client ? /lender/i : /architect.*contractor/i,
			);
			assert.doesNotMatch(
				JSON.stringify(result.draft),
				/Private|financ|project|research|75|referr/i,
			);
			assert.deepEqual(
				await draft({
					...item.target,
					peer: { ...item.target.peer, contact_id: id(99) },
				}),
				{ state: "changed" },
			);
		}
	});
}

test("a represented business and distinct secondary client each get one row, and a dated need wins across deals", async (t) => {
	const { seed, page, draft } = await scenario(t);
	await seed(
		lender +
			person(80) +
			profile(80) +
			person(81) +
			profile(81) +
			`
		insert into party (id,kind,name,how_found) values ('${id(70)}','company','Practice','example');
		insert into party_company (person_id,company_id) values ('${id(80)}','${id(70)}');` +
			profile(70) +
			deal(91, 70) +
			deal(92, 70) +
			`
		insert into deal_party (deal_id,party_id,role) values ('${id(91)}','${id(80)}','client_contact'),
			('${id(92)}','${id(80)}','client_contact'), ('${id(91)}','${id(81)}','client_contact');`,
	);
	const before = (await page()).items;
	assert.deepEqual(
		before.map((i) => i.target.peer.id),
		[id(70), id(81)],
	);
	assert.equal(before[0]?.target.peer.contact_id, id(80));
	const original = before[0]?.target;
	assert.ok(original?.peer.kind === "client");
	assert.equal(original.peer.deal_id, id(91));
	await seed(
		`insert into deal_plan_date (deal_id,todo,target_on) values ('${id(92)}','financing_prework','2026-12-29');`,
	);
	const next = (await page()).items[0]?.target.peer;
	assert.ok(next?.kind === "client");
	assert.equal(next.deal_id, id(92));
	assert.deepEqual(await draft(original), { state: "changed" });
	await seed(`update client set status='paused' where party_id='${id(81)}';
		update client set owner_user_id='${other}' where party_id in ('${id(70)}','${id(80)}');`);
	assert.deepEqual((await page()).items, []);
});

const firmAndPerson =
	lender +
	practice +
	`insert into party (id,kind,name,how_found) values ('${id(70)}','company','Practice','example');
	insert into party_company (person_id,company_id) values ('${id(90)}','${id(70)}');` +
	profile(70) +
	deal(92, 70) +
	`insert into deal_party (deal_id,party_id,role) values ('${id(92)}','${id(90)}','client_contact');`;

test("a person and their firm share one introduction across deals and only the winner can draft", async (t) => {
	const { seed, page, draft } = await scenario(t);
	await seed(firmAndPerson);
	const tied = (await page()).items;
	assert.deepEqual(
		tied.map((i) => i.target.peer.id),
		[id(70)],
	);
	const firm = tied[0];
	assert.ok(firm);
	assert.equal((await draft(firm.target)).state, "ready");
	await seed(match);
	const ranked = (await page()).items;
	assert.deepEqual(
		ranked.map((i) => i.target.peer),
		[
			{
				kind: "client",
				id: id(90),
				contact_id: id(90),
				deal_id: id(91),
				todo: "financing_prework",
			},
		],
	);
	assert.deepEqual(await draft(firm.target), { state: "changed" });
});

test("private exclusions follow the selected contact and firm in either direction", async (t) => {
	const { seed, first, page, draft } = await scenario(t);
	await seed(firmAndPerson + match);
	const excluded = async (record: number, key: string) => {
		const { target } = await first();
		assert.equal(target.peer.id, id(record));
		const excludedPairs = new Set([key]);
		assert.deepEqual((await page({ excludedPairs })).items, []);
		assert.deepEqual(await draft(target, excludedPairs), { state: "changed" });
	};
	await excluded(90, introPairKey(id(70), id(10)));
	await excluded(90, introPairKey(id(70), id(11)));
	await seed(`insert into deal_phase_change (deal_id,phase,happened_at)
		values ('${id(91)}','closed','2026-12-10');`);
	await excluded(70, introPairKey(id(10), id(90)));
});

for (const [side, key] of [
	["client", introPairKey(id(10), id(90))],
	["vendor", introPairKey(id(95), id(70))],
] as const) {
	test(`a private exclusion follows the ${side} firm across different contacts`, async (t) => {
		const { seed, first, page, draft } = await scenario(t);
		await seed(
			firmAndPerson +
				match +
				person(80) +
				person(95) +
				`
			insert into party_company (person_id,company_id) values
				('${id(80)}','${id(70)}'), ('${id(95)}','${id(10)}');`,
		);
		assert.equal((await first()).target.peer.id, id(90));
		const excludedPairs = new Set([key]);
		await seed(`insert into deal_phase_change (deal_id,phase,happened_at)
			values ('${id(91)}','closed','2026-12-10');
			update deal_party set party_id='${id(80)}' where deal_id='${id(92)}' and role='client_contact';`);
		const { target } = await first();
		assert.equal(target.peer.id, id(70));
		assert.equal(target.peer.contact_id, id(80));
		assert.equal(target.contact_id, id(11));
		assert.equal((await draft(target)).state, "ready");
		assert.deepEqual(
			{
				count: (await page({ excludedPairs })).items.length,
				draft: (await draft(target, excludedPairs)).state,
			},
			{ count: 0, draft: "changed" },
		);
	});
}

test("service and territory joins deduplicate before the cursor and subtract private pairs on every handoff", async (t) => {
	const { seed, page, list, draft } = await scenario(t);
	await seed(
		[
			vendor(60, "inspector"),
			vendor(50, "title"),
			vendor(40, "attorney"),
			pair,
			lender,
			vendor(70, "architect", 0),
		].join("") +
			`
		insert into party_territory (party_id,territory_id,started_on)
		select party_id,'${id(5)}','2026-01-01' from party_role where role='vendor';`,
	);
	const { items, next } = await page();
	const ids = items.map((i) => i.people.map((p) => p.id));
	assert.deepEqual(ids, [
		[id(10), id(40)],
		[id(10), id(50)],
		[id(20), id(30)],
	]);
	assert.ok(next);
	const more = await page({ after: next });
	assert.equal(more.next, null);
	assert.deepEqual(
		more.items.map((i) => i.people.map((p) => p.id)),
		[[id(30), id(60)]],
	);
	assert.ok(
		items.every(
			(i) => i.why.kind === "vendor" && i.why.territory.id === territory,
		),
	);
	assert.deepEqual(await list({ after: "bad" }), { unavailable: true });
	const excludedPairs = new Set([introPairKey(id(40), id(10))]);
	assert.deepEqual((await page({ excludedPairs })).items, [
		...items.slice(1),
		...more.items,
	]);
	const first = items[0];
	assert.ok(first);
	assert.deepEqual(await draft(first.target, excludedPairs), {
		state: "changed",
	});
	await seed(
		`insert into merged_party (id,survivor_id) values ('${id(99)}','${id(10)}');`,
	);
	assert.deepEqual(
		await page({ excludedPairs: new Set([introPairKey(id(99), id(40))]) }),
		await page({ excludedPairs }),
	);
});

test("a level-zero firm yields to its eligible person vendor for introductions", async (t) => {
	const { seed, page, draft } = await scenario(t);
	await seed(
		practice +
			vendor(10, "lender", 0) +
			`
		insert into party_role (party_id,role,owner_user_id,relationship_level)
			values ('${id(11)}','vendor','${owner}',2);
		insert into party_role (party_id,role) values ('${id(11)}','lender');
		insert into party_territory (party_id,territory_id) values ('${id(11)}','${territory}');`,
	);
	const { items } = await page();
	assert.deepEqual(
		items.map((item) => item.target.vendor_id),
		[id(11)],
	);
	const [item] = items;
	assert.ok(item);
	assert.equal((await draft(item.target)).state, "ready");
	await seed(
		`update party_role set relationship_level=1 where party_id='${id(10)}' and role='vendor';`,
	);
	assert.deepEqual(
		(await page()).items.map((item) => item.target.vendor_id),
		[id(10)],
	);
});

test("only applicable legal items produce a need and an assigned provider fills its role", async (t) => {
	const { seed, page } = await scenario(t);
	await seed(
		lender +
			vendor(20, "attorney") +
			vendor(30, "inspector") +
			vendor(40, "title") +
			vendor(50, "contractor") +
			person(90) +
			profile(90) +
			deal(91, 90, "legal") +
			`
		insert into party_link (party_id,other_party_id,kind) values ('${id(10)}','${id(20)}','knows'), ('${id(10)}','${id(40)}','knows'), ('${id(50)}','${id(30)}','knows');`,
	);
	const todos = async (after?: string) =>
		(await page(after ? { after } : {})).items.map(
			(i) => i.target.peer.kind === "client" && i.target.peer.todo,
		);
	assert.deepEqual(await todos(), [
		"financing_commitment",
		"attorney_comments",
		"inspections",
	]);
	const next = (await page()).next;
	assert.ok(next);
	assert.deepEqual(await todos(next), ["title_commitment"]);
	await seed(
		vendor(60, "lender", 0) +
			`
		insert into deal_party (deal_id,party_id,role) values ('${id(91)}','${id(60)}','vendor'), ('${id(91)}','${other}','attorney');`,
	);
	assert.deepEqual(await todos(), ["inspections", "title_commitment"]);
	await seed(`update deal set kind='lease';`);
	assert.deepEqual(await todos(), ["ti_scope"]);
});

test("an address revision, a firm hold, loss of market coverage and a closed need invalidate review", async (t) => {
	const { seed, first, draft, omit } = await scenario(t);
	await seed(practice + lender);
	const { target } = await first();
	await seed(
		`update party_email set address='new@example.test' where party_id='${id(90)}';`,
	);
	assert.deepEqual(await draft(target), { state: "changed" });
	const updated = await first();
	await seed(
		`insert into do_not_contact (party_id,reason) values ('${id(10)}','Hold');`,
	);
	await omit(updated.target);
	await seed(`delete from do_not_contact;`);
	assert.deepEqual(await first(), updated);
	await seed(`update party_territory set territory_id='${id(5)}';`);
	await omit(updated.target);
	await seed(
		`update party_territory set territory_id='${territory}'; update deal set kind='lease';`,
	);
	await omit(updated.target);
});

test("a mismatched practice vertical cannot be rescued by a specialty", async (t) => {
	const { seed, first, omit } = await scenario(t);
	await seed(
		lender +
			practice +
			`
		insert into specialty values ('dental','  DENTAL  ');
		insert into party_specialty (person_id,specialty) values ('${id(90)}','dental');
		insert into vendor_vertical (party_id,vertical) values ('${id(10)}','Dental');`,
	);
	const { target } = await first();
	await seed(
		`insert into client_vertical (party_id,vertical) values ('${id(90)}','Cardiology');`,
	);
	await omit(target);
});

for (const [reason, change] of [
	[
		"a reversed confirmed intro",
		`insert into introduction (vendor_id,made_by,introduced_party_id) values ('${id(30)}','vendor','${id(21)}')`,
	],
	[
		"a current coworker link",
		person(36) +
			`insert into party_company (person_id,company_id) values ('${id(36)}','${id(30)}');
		insert into party_link (party_id,other_party_id,kind) values ('${id(36)}','${id(21)}','can_introduce')`,
	],
	[
		"a secondary category",
		`insert into party_role (party_id,role) values ('${id(20)}','consultant'), ('${id(30)}','consultant')`,
	],
	[
		"a secondary specialty",
		`insert into specialty values ('one','One'),('two','Two'),('overlap','Overlap');
		insert into party_specialty (person_id,specialty) values ('${id(21)}','one'),('${id(31)}','two'),('${id(21)}','overlap'),('${id(31)}','overlap')`,
	],
	[
		"a rivalry",
		`update party_role set rivalry_note='Example concern' where party_id='${id(30)}' and role='vendor'`,
	],
	[
		"a territory change",
		`update party_territory set started_on='2026-12-16' where party_id='${id(30)}'`,
	],
	...["closed", "research"].map(
		(phase) =>
			[
				`a ${phase} deal team`,
				person(90) +
					profile(90) +
					deal(91, 90, phase) +
					`
		insert into deal_party (deal_id,party_id,role) values ('${id(91)}','${id(21)}','agent'),('${id(91)}','${id(30)}','client_contact')`,
			] as const,
	),
] as const) {
	test(`${reason} excludes both directions and blocks the draft`, async (t) => {
		const { seed, first, omit } = await scenario(t);
		await seed(pair);
		const { target } = await first();
		await seed(change);
		await omit(target);
	});
}

test("removing a deal participant keeps the team connected even after a merge", async (t) => {
	const { seed, save, first, omit } = await scenario(t);
	await seed(pair + person(90) + profile(90) + deal(91, 90, "closed"));
	const { target } = await first();
	await seed(`insert into deal_party (deal_id,party_id,role) values
		('${id(91)}','${id(21)}','agent'), ('${id(91)}','${id(30)}','vendor');`);
	await omit(target);
	const [status, result] = await save(
		{ user: "joe" },
		`deals/${id(91)}/parties/remove`,
		{ idempotency_key: randomUUID(), party_id: id(21), role: "agent" },
	);
	assert.equal(status, 200, JSON.stringify(result));
	await omit(target);
	await seed(`${person(25)}select merge_party('${id(21)}','${id(25)}');`);
	await omit(target);
});

test("only a validated pending review in the viewer's own mailbox withholds a pair", async (t) => {
	const { seed, read, page, first, omit, save } = await scenario(t);
	await seed(lender + practice);
	const { target } = await first();
	const quote = "Looping in my lender Pat Example 11.";
	for (const actor of [other, owner]) {
		const job = {
			job: "mail_capture",
			for_user: actor === owner ? "joe" : "dell",
		};
		const [status, result] = await save(job, "activities", {
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: "2026-12-10T18:00:00Z",
			about: [{ deal_id: id(91) }],
			email: {
				message_id: randomUUID(),
				sender: "one@example.test",
				subject: "Private",
				body: quote,
				recipients: [
					{ address: "pat90@example.test", kind: "to" },
					{ address: "pat11@example.test", kind: "cc" },
				],
			},
		});
		assert.equal(status, 201, JSON.stringify(result));
		const activity = result.activity_id;
		assert.ok(typeof activity === "string");
		const revision = await read(
			async (tx) =>
				(
					await sql<{
						revision: string;
					}>`select ${mailRevision(sql.val(activity), sql.val(actor))} as revision`.execute(
						tx,
					)
				).rows[0]?.revision,
			actor,
		);
		assert.deepEqual(
			await save(job, "mail-introductions", {
				idempotency_key: randomUUID(),
				activity_id: activity,
				revision,
				start: 0,
				end: quote.length,
			}),
			[200, { found: true }],
		);
		if (actor === other) assert.equal((await page()).items.length, 1);
		else await omit(target);
		assert.doesNotMatch(JSON.stringify(await page()), /Looping in/);
	}
	await seed(`update party set name='New Example' where id='${id(11)}';`);
	assert.equal((await page()).items.length, 1);
});

test("approval and actual checklist settlement control the open need, including a custom lender step", async (t) => {
	const { seed, page, first, omit } = await scenario(t);
	await seed(
		lender +
			practice +
			`
		insert into deal_kind (slug,label) values ('other','Other');
		select seed_knowledge_workflows();`,
	);
	assert.deepEqual((await page()).items, []);
	await seed(`
		insert into todo (key,completion_mode) values ('introduce_lenders','evidence');
		insert into playbook_step (workflow_id,version,todo_key,phase,position,label,common)
			select id,1,'introduce_lenders','research',99,'Meet a local lender',true from workflow where deal_kind='purchase';
		select decide_knowledge_revision(id,1,'draft','proposed',null,null) from workflow;
		select decide_knowledge_revision(id,1,'proposed','approved','2000-01-01','2000-01-01') from workflow;`);
	await seed(await readSchema("enforce-workflow-proposal-key.sql"));
	const { target } = await first();
	assert.ok(
		target.peer.kind === "client" && target.peer.todo === "financing_prework",
	);
	await seed(
		`insert into deal_todo_progress (deal_id,todo_key,skip_reason) values ('${id(91)}','financing_prework','Already covered');`,
	);
	const next = await first();
	assert.ok(
		next.why.kind === "client" && next.why.need === "Meet a local lender",
	);
	await seed(
		`insert into deal_todo_progress (deal_id,todo_key,completed_at) values ('${id(91)}','introduce_lenders','2026-12-10');`,
	);
	await omit(next.target);
});

test("only an exact specialty match gets the bonus, and day 14 wins a tie against a vendor pair", async (t) => {
	const { seed, first } = await scenario(t);
	await seed(
		lender +
			pair +
			practice +
			`
		insert into specialty values ('practice','  DENTAL  ');
		insert into party_specialty (person_id,specialty) values ('${id(90)}','practice');
		insert into vendor_vertical (party_id,vertical) values ('${id(10)}','Dental care');`,
	);
	assert.equal((await first()).why.kind, "vendor");
	await seed(`update vendor_vertical set vertical='Dental';`);
	assert.equal((await first()).why.kind, "client");
	await seed(`delete from vendor_vertical;
		insert into deal_plan_date (deal_id,todo,target_on) values ('${id(91)}','financing_prework','2026-12-30');`);
	assert.equal((await first()).why.kind, "vendor");
	await seed(`update deal_plan_date set target_on='2026-12-29';`);
	assert.equal((await first()).why.kind, "client");
	await seed(
		`insert into vendor_vertical (party_id,vertical) values ('${id(20)}','Dental'),('${id(30)}','dental');`,
	);
	assert.equal((await first()).why.kind, "vendor");
	await seed(
		`update party_role set refers_business=false where party_id='${id(20)}' and role='vendor';`,
	);
	assert.equal((await first()).why.kind, "client");
});

test("the client's address must be unique, unheld and on an unambiguous current affiliation", async (t) => {
	const { seed, first, omit } = await scenario(t);
	await seed(
		lender +
			practice +
			person(88) +
			`
		insert into party (id,kind,name) values ('${id(85)}','company','Group'), ('${id(86)}','company','Lab');
		insert into party_company (person_id,company_id) values ('${id(88)}','${id(85)}'), ('${id(90)}','${id(85)}');
		insert into do_not_contact (party_id,reason) values ('${id(88)}','Held coworker');`,
	);
	const { target } = await first();
	await seed(
		`insert into party_email (party_id,address,label) values ('${other}','pat90@example.test','work');`,
	);
	await omit(target);
	await seed(`delete from party_email where party_id='${other}';
		insert into do_not_contact (party_id,reason) values ('${id(85)}','Held firm');`);
	await omit(target);
	await seed(`delete from do_not_contact;
		insert into party_company (person_id,company_id) values ('${id(90)}','${id(86)}');`);
	await omit(target);
});

test("closed dates on a link do not block a pair, and adding higher ranked pairs preserves an off-page draft", async (t) => {
	const { seed, first, draft, page } = await scenario(t);
	await seed(
		pair +
			`
		insert into party_link (party_id,other_party_id,kind,started_on,ended_on) values
			('${id(30)}','${id(20)}','knows','2025-02-01','2026-12-15'),
			('${id(20)}','${id(30)}','can_introduce','2026-12-16',null);`,
	);
	const { target } = await first();
	await seed(
		vendor(100, "architect", 3) +
			vendor(110, "contractor", 3) +
			vendor(120, "contractor", 3) +
			vendor(130, "contractor", 3),
	);
	assert.ok((await page()).next);
	assert.equal((await draft(target)).state, "ready");
});

test("assigning an existing provider's contact fills the generic vendor role", async (t) => {
	const { seed, first, omit } = await scenario(t);
	await seed(lender + practice + vendor(20, "lender", 0));
	const { target } = await first();
	await seed(
		`insert into deal_party (deal_id,party_id,role) values ('${id(91)}','${id(21)}','vendor');`,
	);
	await omit(target);
});

test("ten times as many clients and providers use the same read budget, including collisions", async (t) => {
	const { seed, page } = await scenario(t);
	const batch = (n: number) =>
		vendor(n, "lender") +
		person(n + 3) +
		profile(n + 3) +
		deal(n + 4, n + 3) +
		`insert into party_link (party_id,other_party_id,kind) values ('${id(n + 1)}','${id(n + 3)}','knows');`;
	await seed(batch(100));
	const query = t.mock.method(pg.Client.prototype, "query");
	const measure = async () => {
		const start = query.mock.callCount();
		const result = await page();
		return { result, calls: query.mock.callCount() - start };
	};
	const small = await measure();
	assert.equal(small.result.items.length, 0);
	assert.ok(small.calls > 0);
	await seed(Array.from({ length: 9 }, (_, i) => batch(110 + i * 10)).join(""));
	const large = await measure();
	assert.equal(large.result.items.length, 3);
	assert.ok(large.result.next);
	assert.equal(large.calls, small.calls);
});

test("client introduction needs stay scoped to the focus owner's market deals", async (t) => {
	const { seed, first, page } = await scenario(t);
	await seed(lender + practice);
	assert.equal((await first()).target.peer.kind, "client");
	await seed(`update deal set owner_user_id='${other}' where id='${id(91)}'`);
	assert.deepEqual((await page()).items, []);
	await seed(
		`update deal set owner_user_id='${owner}',market_id=null where id='${id(91)}'`,
	);
	assert.deepEqual((await page()).items, []);
});
