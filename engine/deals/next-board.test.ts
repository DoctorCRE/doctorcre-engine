import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { dealAttention, unansweredDealMail } from "./attention.ts";
import type { Scope } from "./board.ts";
import { documentProposal } from "./date-review.ts";
import {
	boardReadQuery,
	readFlaggedBoardDeals,
	readLocalBoardHeadlineRows,
	readNextBoard,
	readNextBoardDeals,
	selectDealState,
	selectNextDealsWithFacts,
} from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";
import {
	planFactsOf,
	SIGNED_REPRESENTATION_AGREEMENT_KIND,
} from "./plan-read.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// A national clinic location, a doctor, a dental group and a location that left its brand, each with an open deal,
// one closed deal, two invoiced deals still in negotiation, one with no commission, a deal paid before its invoice,
// and an other-type deal with no phase events.
const OLD = `
insert into public.actor (id, slug, kind, display_name) values
 ('${id(1)}', 'partner_one', 'human', 'Example Partner One'),
 ('${id(2)}', 'dell', 'human', 'Example Partner Two'),
 ('${id(3)}', 'example_job', 'automation', 'Example job');
insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Example active', true, 1);
insert into public.party (id, kind, name, created_by, updated_by) values
 ('${id(16)}', 'org', 'Example National Brand', '${id(1)}', '${id(1)}'),
 ('${id(11)}', 'person', 'Dr. Jo Example', '${id(1)}', '${id(1)}'),
 ('${id(12)}', 'org', 'Example Dental Group', '${id(1)}', '${id(1)}'),
 ('${id(13)}', 'org', 'Example Former Location', '${id(1)}', '${id(1)}');
insert into public.party (id, kind, name, org_id, created_by, updated_by) values
 ('${id(10)}', 'org', 'Example Clinic Location', '${id(16)}', '${id(1)}', '${id(1)}');
update public.party set org_id = '${id(16)}' where id = '${id(11)}';
insert into public.client_type (slug, label) values ('national_account', 'Example account');
insert into public.client_status (slug, label) values ('engaged', 'Example engaged');
insert into public.client (id, party_id, status, client_type, acquisition_source, created_by, updated_by) values
 ('${id(20)}', '${id(10)}', 'engaged', null, 'Example referral', '${id(1)}', '${id(1)}'),
 ('${id(21)}', '${id(11)}', 'engaged', null, 'Example referral', '${id(1)}', '${id(1)}'),
 ('${id(22)}', '${id(12)}', 'engaged', null, 'Example referral', '${id(1)}', '${id(1)}'),
 ('${id(23)}', '${id(16)}', 'engaged', 'national_account', 'Example referral', '${id(1)}', '${id(1)}'),
 ('${id(24)}', '${id(13)}', 'engaged', null, 'Example referral', '${id(1)}', '${id(1)}');
insert into public.national_account_owner (account_client_id, owner_actor_id, set_by) values ('${id(23)}', '${id(2)}', '${id(1)}');
insert into public.vendor_market (slug, name, kind, boundary, source, reviewed_by, reviewed_at) values
 ('example-bay', 'Example Bay', 'market', 'Example counties', 'Example review', '${id(1)}', '2025-01-01');
insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1), ('startup', 'Example startup', 2),
 ('relocation', 'Example relocation', 3), ('other', 'Example other', 4), ('renewal', 'Example renewal', 5);
insert into public.deal_phase (slug, label) values ('touring', 'Example touring'), ('negotiation', 'Example negotiation'),
 ('closed', 'Example closed'), ('invoiced', 'Example invoiced');
insert into public.deal_lane (slug, label, sort) values ('national', 'Example national', 1);
insert into public.deal (id, client_id, name, deal_type, phase, owner, city, attention, created_by, updated_by, created_at) values
 ('${id(34)}', '${id(24)}', 'Example former brand lease', 'lease', 'touring', 'partner_one', null, false, '${id(1)}', '${id(1)}', '2025-01-05'),
 ('${id(31)}', '${id(21)}', 'Example startup office', 'startup', 'touring', 'dell', 'Example Bay', true, '${id(1)}', '${id(1)}', '2025-01-02'),
 ('${id(33)}', '${id(22)}', 'Example closed lease', 'lease', 'closed', 'partner_one', 'Example Bay', false, '${id(1)}', '${id(1)}', '2024-06-01');
-- National with no city, so today's market is empty though the copy takes the assignment's.
insert into public.deal (id, client_id, name, deal_type, phase, owner, lane, created_by, updated_by, created_at) values
 ('${id(30)}', '${id(20)}', 'Example clinic lease', 'lease', 'negotiation', 'partner_one', 'national', '${id(1)}', '${id(1)}', '2025-01-01');
insert into public.deal_market_assignment (deal_id, agent_name, market, source, set_by) values
 ('${id(30)}', 'Example Agent', 'Example Bay', 'Example source', '${id(1)}');
insert into public.deal (id, client_id, name, deal_type, phase, owner, city, invoiced_on, created_by, updated_by, created_at) values
 ('${id(35)}', '${id(21)}', 'Example invoiced lease', 'lease', 'negotiation', 'partner_one', 'Example Bay', '2025-02-01',
 '${id(1)}', '${id(1)}', '2025-01-06');
insert into public.commission (id, deal_id, gross_amount, status, invoiced_on, created_by) values
 ('${id(50)}', '${id(35)}', 1000, 'invoiced', '2025-02-01', '${id(1)}');
insert into public.deal (id, client_id, name, deal_type, phase, owner, invoiced_on, created_by, updated_by, created_at) values
 ('${id(36)}', '${id(22)}', 'Example invoiced lease without commission', 'lease', 'negotiation', 'partner_one', '2025-02-02', '${id(1)}', '${id(1)}', '2025-01-07'),
 ('${id(37)}', '${id(21)}', 'Example other office', 'other', 'touring', 'partner_one', null, '${id(1)}', '${id(1)}', '2025-01-08'),
 ('${id(38)}', '${id(22)}', 'Example lease paid before invoice', 'lease', 'touring', 'partner_one', null, '${id(1)}', '${id(1)}', '2025-01-09');
insert into public.commission (id, deal_id, gross_amount, status, received_on, created_by) values
 ('${id(51)}', '${id(38)}', 1000, 'received', '2025-02-03', '${id(1)}');
insert into public.deal (id, client_id, name, deal_type, phase, owner, city, operating_state, parking_reason, parking_note, parked_at, parked_by,
 created_by, updated_by, created_at) values
 ('${id(32)}', '${id(22)}', 'Example dental move', 'relocation', 'negotiation', 'partner_one', 'Example Bay', 'parked', 'client_paused',
 'Example pause', '2025-03-04T05:06:07Z', '${id(2)}', '${id(1)}', '${id(1)}', '2025-01-03');
insert into public.event (id, subject_type, subject_id, field, old_value, new_value, occurred_at, actor_id, verb, cause) values
 ('${id(40)}', 'deal', '${id(30)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-02', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(41)}', 'deal', '${id(31)}', 'phase', null, '{"phase":"touring"}', '2025-01-03', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(42)}', 'deal', '${id(32)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-04', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(43)}', 'deal', '${id(33)}', 'phase', null, '{"phase":"negotiation"}', '2024-06-02', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(44)}', 'deal', '${id(33)}', 'phase', '{"phase":"negotiation"}', '{"phase":"closed"}', '2024-09-01', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(45)}', 'deal', '${id(34)}', 'phase', null, '{"phase":"touring"}', '2025-01-06', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(46)}', 'deal', '${id(35)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-07', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(47)}', 'deal', '${id(36)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-08', '${id(1)}', 'update-deal', 'human_stated');
update public.deal set closed_on = '2024-09-01' where id = '${id(33)}';
update public.deal set city = 'Unmapped Example City' where id = '${id(37)}';
insert into public.deal (id, client_id, name, deal_type, phase, outcome, owner, created_by, updated_by, created_at) values
 ('${id(39)}', '${id(22)}', 'Example undated won lease', 'renewal', 'closed', 'won', 'partner_one', '${id(1)}', '${id(1)}', '2024-06-03'),
 ('${id(40)}', '${id(22)}', 'Example undated lost lease', 'renewal', 'negotiation', 'lost', 'partner_one', '${id(1)}', '${id(1)}', '2024-06-04');
update public.deal set operating_state = 'parked', parking_reason = 'other', parking_note = 'Example old pause',
 parked_at = '2024-07-01T14:00:00Z', parked_by = '${id(3)}' where id = '${id(39)}';
insert into public.deal (id, client_id, name, deal_type, phase, owner, closed_on, created_by, updated_by) values
 ('${id(41)}', '${id(22)}', 'Example closed without a date', 'lease', 'closed', 'partner_one', null, '${id(1)}', '${id(1)}'),
 ('${id(42)}', '${id(22)}', 'Example invoiced without a date', 'lease', 'invoiced', 'partner_one', null, '${id(1)}', '${id(1)}'),
 ('${id(43)}', '${id(22)}', 'Example closing date only', 'lease', 'negotiation', 'partner_one', '2024-10-01', '${id(1)}', '${id(1)}');
`;

// The partners' reviewed first known dates and ladders, which the account, brand and commission copies need.
// The clinic joined its brand after its deal opened; today's board groups by membership as it stands now.
const COPIES: [file: string, input?: string][] = [
	["copy-parties.sql"],
	[
		"copy-markets.sql",
		`create temp table copy_market_county (market_slug text not null, county_fips text not null) on commit drop;
 insert into copy_market_county values ('example-bay', '01001');`,
	],
	[
		"copy-leads-clients.sql",
		`create temp table copy_how_found (old_type text, source text, how_found text, primary key (old_type, source)) on commit drop;
 insert into copy_how_found values ('client', 'Example referral', 'referral');`,
	],
	[
		"copy-national-account-owners.sql",
		`create temp table copy_account_owner_date (account_client_id uuid primary key, started_on date not null) on commit drop;
 insert into copy_account_owner_date values ('${id(23)}', '2024-03-01');`,
	],
	[
		"copy-client-brands.sql",
		`create temp table copy_client_brand_date (location_client_id uuid primary key, started_on date not null) on commit drop;
 insert into copy_client_brand_date values ('${id(20)}', '2025-06-01'), ('${id(21)}', '2024-03-01');`,
	],
	["copy-deals.sql"],
	[
		"copy-commissions.sql",
		`insert into commission_tier values ('${id(1)}', 1, '${id(2)}', 0.6);`,
	],
];

// History today's tables no longer hold: the former location's brand and the account's earlier owner.
const HISTORY = `
insert into client_brand (location_id, brand_id, started_on, ended_on) values ('${id(13)}', '${id(16)}', '2023-01-01', '2024-01-01');
insert into party (id, kind, name) values ('${id(450)}', 'person', 'Example Former Owner');
insert into app_user (id, slug, is_account_partner) values ('${id(450)}', 'joe', true);
insert into national_account_owner (account_id, owner_id, started_on, ended_on) values ('${id(16)}', '${id(450)}', '2023-01-01', '2024-03-01');
`;

async function seedBoard({ db, setup }: ReturnType<typeof copyTest>) {
	await setup();
	await db.query(`begin; ${OLD} commit;`);
	for (const [file, input = ""] of COPIES) {
		await db.query(
			`begin; select set_config('engine.job', 'old_system', true); ${input}`,
		);
		await db.query(await readSchema(file));
		await db.query("commit");
	}
	await db.query(
		`begin; select set_config('engine.job', 'old_system', true); ${HISTORY} commit;`,
	);
}

const boardFixture = copyTest();
const { db, connectionString } = boardFixture;
before(() => seedBoard(boardFixture));
after(boardFixture.cleanup);

test("the board shows every open deal, owner, parking, national account, former brand and phase without events", async () => {
	const deals = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoardDeals(tx, { workspace: "all", account: null }),
	);
	assert.deepEqual(
		deals.map((d) => [d.name, d.owner, d.parked_by, d.account_owner]),
		[
			["Example clinic lease", "partner_one", null, "dell"],
			["Example dental move", "partner_one", "dell", null],
			["Example former brand lease", "partner_one", null, null],
			["Example lease paid before invoice", "partner_one", null, null],
			["Example other office", "partner_one", null, "dell"],
			["Example startup office", "dell", null, "dell"],
		],
	);
});

test("each deal answers its latest change as the one a save says it saw", async () => {
	const deals = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoardDeals(tx, { workspace: "all", account: null }),
	);
	const { rows } = await db.query<{ id: string; seen: string }>(
		`select record ->> 'id' as id, max(id) as seen from change where table_name = 'deal' group by 1`,
	);
	const latest = new Map(rows.map((row) => [row.id, Number(row.seen)]));
	assert.deepEqual(
		deals.map((deal) => deal.seen),
		deals.map((deal) => latest.get(String(deal.id))),
	);
	assert.ok(deals.every((deal) => deal.seen > 0));
});

const allBoards: Scope = { workspace: "all", account: null };

type PlanNode = {
	"Relation Name"?: string;
	"CTE Name"?: string;
	"Actual Loops": number;
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	Plans?: PlanNode[];
};

function planNodes(plan: PlanNode): PlanNode[] {
	return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}

test("the protected board read batches phase, audit and activity lookups", async (t) => {
	const rollback = new Error("roll back the board plan fixture");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into activity (id, kind, summary, happened_at) values
			(${id(990)}, 'meeting', 'Example meeting', '2025-01-06T18:00:00Z'),
			(${id(991)}, 'note', 'Example note', '2025-01-07T18:00:00Z')`.execute(tx);
			await sql`insert into activity_about (activity_id, deal_id) values
			(${id(990)}, ${id(30)}), (${id(991)}, ${id(30)})`.execute(tx);
			await sql`insert into next_step (deal_id, owner_party_id, what) values
			(${id(30)}, ${id(1)}, 'Example first action'),
			(${id(34)}, ${id(2)}, 'Example second action')`.execute(tx);
			await sql`
				insert into deal (id, name, owner_user_id)
				select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
					'Example board deal ' || n, ${id(1)}
				from generate_series(2001, 2180) n
			`.execute(tx);
			await sql`
				insert into deal_party (deal_id, party_id, role)
				select d.id, c.party_id, 'client'
				from deal d join deal_party c on c.role = 'client'
					and c.deal_id = (case when right(d.id::text, 1) in ('0', '2', '4', '6', '8')
						then ${sql.lit(id(30))} else ${sql.lit(id(34))} end)::uuid
				where d.name like 'Example board deal %';
				insert into deal_phase_change (deal_id, happened_at, phase)
				select id, '2025-01-04', 'negotiation' from deal where name like 'Example board deal %';
				insert into activity (id, kind, summary, happened_at)
				select id, 'email', 'Example board mail', '2025-01-05' from deal where name like 'Example board deal %';
				insert into activity_about (activity_id, deal_id)
				select id, id from deal where name like 'Example board deal %';
				insert into next_step (deal_id, owner_party_id, what)
				select id, owner_user_id, 'Example board step' from deal where name like 'Example board deal %';
			`.execute(tx);
			await sql`reset role`.execute(tx);
			await sql`revoke select on next.change from engine_reader`.execute(tx);
			await sql`set local role engine_reader`.execute(tx);
			await sql`set local search_path = next_partner, next, pg_temp`.execute(
				tx,
			);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			assert.partialDeepStrictEqual(board.deals, [
				{
					id: id(30),
					last_touch: "2025-01-06",
					last_step: { kind: "meeting", summary: "Example meeting" },
				},
			]);
			const result = await sql<{ "QUERY PLAN": { Plan: PlanNode }[] }>`
			explain (analyze, buffers, format json) ${boardReadQuery(tx, allBoards)}`.execute(
				tx,
			);
			const plan = result.rows[0]?.["QUERY PLAN"][0]?.Plan;
			assert.ok(plan);
			const nodes = planNodes(plan);
			const loops = (name: string) =>
				nodes
					.filter(
						(node) => (node["Relation Name"] ?? node["CTE Name"]) === name,
					)
					.map((node) => node["Actual Loops"]);
			const singleScans = [
				"deal_phase_change",
				"change",
				"activity_about",
				"market",
			];
			const batchedScans = [
				"activity",
				"board_audit",
				"email",
				"party_email",
				"next_step",
				"critical_date",
				"commission_payment",
			];
			for (const relation of [...singleScans, ...batchedScans]) {
				t.diagnostic(`${relation} loops: ${loops(relation).join(", ")}`);
			}
			t.diagnostic(
				`Shared buffers: ${(plan["Shared Hit Blocks"] ?? 0) + (plan["Shared Read Blocks"] ?? 0)}`,
			);
			for (const relation of singleScans)
				assert.deepEqual(loops(relation).filter(Boolean), [1], relation);
			assert.deepEqual(
				Object.fromEntries(
					batchedScans.map((name) => [
						name,
						loops(name).filter((count) => count > 1),
					]),
				),
				Object.fromEntries(batchedScans.map((name) => [name, []])),
			);
			throw rollback;
		}),
		rollback,
	);
});

test("batched lists match the individual lists for every workspace and keep account summaries global", async () => {
	await nextPartnerRead(connectionString, "partner_one", async (tx) => {
		const account = id(16);
		for (const scope of [
			allBoards,
			{ workspace: "team", account: null },
			{ workspace: "national_account", account: null },
			{ workspace: "national_account", account },
			{ workspace: "national_account", account: id(999) },
		] satisfies Scope[]) {
			const board = await boardReadQuery(
				tx,
				scope,
				"all",
			).executeTakeFirstOrThrow();
			assert.deepEqual(
				board.deals.map(
					({
						card_attention,
						open_actions,
						client_actions,
						timeline_facts,
						last_step,
						client_portal_url,
						...deal
					}) => deal,
				),
				await readNextBoardDeals(tx, scope),
				`${scope.workspace} open and parked cards`,
			);
			assert.deepEqual(
				board.closed_deals,
				await readNextBoardDeals(tx, scope, "closed"),
			);
			assert.deepEqual(
				board.lost_deals,
				await readNextBoardDeals(tx, scope, "lost"),
			);
			const owner = await tx
				.selectFrom("national_account_owner")
				.select("id")
				.where("account_id", "=", account)
				.executeTakeFirstOrThrow();
			const revision = await sql<{ seen: number }>`
				select max(id)::float8 as seen from next_partner.change
				where table_name = 'national_account_owner' and record = jsonb_build_object('id', ${owner.id}::uuid)
			`.execute(tx);
			assert.deepEqual(board.accounts, [
				{
					account_client_id: account,
					account_name: "Example National Brand",
					account_owner: "dell",
					base_version: revision.rows[0]?.seen,
					account_client_ref: null,
					open_deals: 3,
					parked_deals: 0,
					attention_deals: 0,
					overdue_deals: 0,
					stale_deals: 3,
				},
			]);
		}
	});
});

test("open cards keep the recorded city, including cities without a named market", async () => {
	const deals = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoardDeals(tx, allBoards),
	);
	assert.deepEqual(
		deals
			.filter((deal) => [id(30), id(31), id(37)].includes(deal.id))
			.map((deal) => [deal.id, deal.market]),
		[
			[id(30), null],
			[id(37), "Unmapped Example City"],
			[id(31), "Example Bay"],
		],
	);
});

test("imported deals keep their recorded city and carry their named market", async () => {
	const { rows } = await db.query<{ id: string }>(
		"select id from market where name = 'Example Bay'",
	);
	await nextTransaction(connectionString, "read", async (tx) => {
		const board = await readNextBoardDeals(tx, allBoards);
		const detail = await readNextDealDetail(tx, id(31));
		assert.ok(!("error" in detail));
		assert.deepEqual(
			[board.find((deal) => deal.id === id(31)), detail].map((deal) => [
				deal?.market,
				deal?.market_id,
			]),
			[
				["Example Bay", rows[0]?.id],
				["Example Bay", rows[0]?.id],
			],
		);
		const national = board.find((deal) => deal.id === id(30));
		assert.deepEqual(
			[national?.market, national?.market_id],
			[null, rows[0]?.id],
		);
	});
});

test("an imported loss without phase events stays off the open board", async () => {
	const deals = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoardDeals(tx, allBoards),
	);
	assert.ok(deals.every((deal) => deal.id !== id(40)));
});

test("an imported close date keeps a deal in a live phase off the open board", async () => {
	const deals = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoardDeals(tx, allBoards),
	);
	assert.ok(deals.every((deal) => deal.id !== id(43)));
});

test("closed and lost lists keep the recorded outcome even without a close date or phase events", async () => {
	await nextTransaction(connectionString, "read", async (tx) => {
		const closed = await readNextBoardDeals(tx, allBoards, "closed");
		assert.deepEqual(
			closed.map((d) => [d.id, d.phase, d.outcome, d.closed_on, d.invoiced_on]),
			[
				[id(43), "negotiation", null, "2024-10-01", null],
				[id(33), "closed", null, "2024-09-01", null],
				[id(41), "closed", null, null, null],
				[id(35), "negotiation", null, null, "2025-02-01"],
				[id(36), "negotiation", null, null, "2025-02-02"],
				[id(42), "invoiced", null, null, null],
				[id(39), "closed", "won", null, null],
			],
		);
		const lost = await readNextBoardDeals(tx, allBoards, "lost");
		assert.deepEqual(
			lost.map((d) => [d.id, d.phase, d.outcome, d.closed_on]),
			[[id(40), "negotiation", "lost", null]],
		);
		const national = await readNextBoardDeals(
			tx,
			{ workspace: "national_account", account: id(16) },
			"closed",
		);
		assert.deepEqual(
			national.map((d) => d.id),
			[id(35)],
		);
	});
});

test("the deal page shares the card's copied phase, outcome and close date", async () => {
	await nextTransaction(connectionString, "read", async (tx) => {
		const closed = await readNextBoardDeals(tx, allBoards, "closed");
		const lost = await readNextBoardDeals(tx, allBoards, "lost");
		for (const dealId of [id(39), id(40), id(43)]) {
			const card = [...closed, ...lost].find((deal) => deal.id === dealId);
			assert.ok(card);
			const page = await readNextDealDetail(tx, dealId);
			assert.ok("id" in page);
			assert.deepEqual(
				[page.phase, page.outcome, page.closed_on],
				[card.phase, card.outcome, card.closed_on],
			);
		}
	});
});

test("copied ended renewals show the unrecorded lease and copied parking names automation", async () => {
	await nextTransaction(connectionString, "read", async (tx) => {
		const board = await readNextBoard(tx, {
			partner: "partner_one",
			include: "all",
		});
		const closed = board.closed_deals?.find((deal) => deal.id === id(39));
		const renewal = {
			kind: null,
			type: "renewal",
			reason: "renewal",
			renewal_lease_unrecorded: true,
		};
		const parking = {
			operating_state: "parked",
			parking_reason: "other",
			parking_note: "Example old pause",
			parked_at: "2024-07-01T14:00:00+00:00",
			parked_by: null,
			parked_automatically: true,
		};
		assert.partialDeepStrictEqual(closed, { ...renewal, ...parking });
		assert.partialDeepStrictEqual(await readNextDealDetail(tx, id(39)), {
			...renewal,
			...parking,
			checklist: { template_state: "deal_type_unknown", deal_type: null },
		});
		assert.partialDeepStrictEqual(
			board.lost_deals?.find((deal) => deal.id === id(40)),
			renewal,
		);
		assert.partialDeepStrictEqual(
			await readNextDealDetail(tx, id(40)),
			renewal,
		);
		assert.partialDeepStrictEqual(
			board.deals.find((deal) => deal.id === id(32)),
			{
				parked_by: "dell",
				parked_automatically: false,
			},
		);
	});
});

test("changing a copied parking note replaces the automatic parker with the partner", async () => {
	const rollback = new Error("roll back example parking");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await tx
				.updateTable("deal")
				.set({ parking_note: "Example new pause" })
				.where("id", "=", id(39))
				.execute();
			assert.partialDeepStrictEqual(await readNextDealDetail(tx, id(39)), {
				parked_by: "partner_one",
				parked_automatically: false,
			});
			throw rollback;
		}),
		rollback,
	);
});

test("Deals reads show separate kind and reason and the earliest confirmed date not yet passed", async () => {
	const rollback = new Error("roll back example deal facts");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into property (id, address) values (${id(500)}, '100 Example Road')`.execute(
				tx,
			);
			await sql`insert into lease (id, party_id, property_id)
				values (${id(501)}, ${id(12)}, ${id(500)})`.execute(tx);
			await sql`update deal set kind = 'purchase', reason = 'renewal', renews_lease_id = ${id(501)}
				where id = ${id(39)}`.execute(tx);
			await sql`insert into critical_date (id, deal_id, kind, due_on, source) values
				(${id(502)}, ${id(39)}, 'loi_expiry', '2999-01-01', 'Example proposal'),
				(${id(503)}, ${id(39)}, 'due_diligence', '2999-01-02', 'Example completed date'),
				(${id(504)}, ${id(39)}, 'option_notice', '2999-01-03', 'Example open date'),
				(${id(505)}, ${id(39)}, 'lease_end', '2999-01-04', 'Example later date'),
				(${id(506)}, ${id(39)}, 'lease_commencement', '2000-01-01', 'Example passed date')`.execute(
				tx,
			);
			await sql`update critical_date set status = 'open' where id in (${id(503)}, ${id(504)}, ${id(505)}, ${id(506)})`.execute(
				tx,
			);
			await sql`update critical_date set status = 'done', resolution_reason = 'Example completed'
				where id = ${id(503)}`.execute(tx);

			const board = await readNextBoard(tx, {
				partner: "partner_one",
				include: "all",
			});
			const facts = {
				kind: "purchase",
				reason: "renewal",
				type: "purchase",
				renewal_lease_unrecorded: false,
				next_critical_date: {
					id: id(504),
					kind: "option_notice",
					due_on: "2999-01-03",
				},
			};
			assert.partialDeepStrictEqual(
				board.closed_deals?.find((deal) => deal.id === id(39)),
				facts,
			);
			assert.partialDeepStrictEqual(
				await readNextDealDetail(tx, id(39)),
				facts,
			);
			assert.partialDeepStrictEqual(
				board.deals.find((deal) => deal.id === id(31)),
				{
					kind: null,
					reason: "start_up",
					type: "startup",
					next_critical_date: null,
				},
			);
			throw rollback;
		}),
		rollback,
	);
});

test("National counts a late open step once and skips retained completion and checklist dates", async () => {
	const rollback = new Error("roll back example next steps");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into next_step (id, deal_id, owner_party_id, what, due_on) values
				(${id(509)}, ${id(30)}, ${id(1)}, 'Example send survey', '2000-01-01'),
				(${id(510)}, ${id(30)}, ${id(2)}, 'Example send plans', '2000-01-02'),
				(${id(506)}, ${id(31)}, ${id(1)}, 'Example confirm terms', '2000-01-03')`.execute(
				tx,
			);
			await sql`insert into next_step (deal_id, what, item_title, source_ref, due_on)
				values (${id(37)}, 'Example add file', 'Add file', 'Example checklist', '2000-01-04')`.execute(
				tx,
			);
			await sql`insert into activity (id, kind, happened_at)
				values (${id(507)}, 'call', '2000-01-10T18:00:00Z')`.execute(tx);
			await sql`insert into activity_about (activity_id, deal_id) values (${id(507)}, ${id(31)})`.execute(
				tx,
			);
			await stampNextSave(tx, { job: "old_system", for_user: "partner_one" });
			await sql`insert into proposal (id, kind, activity_id, activity_kind, deal_id, next_step_id, proposed_by_job, evidence)
				values (${id(508)}, 'next_step_done', ${id(507)}, 'call', ${id(31)}, ${id(506)}, 'old_system', 'Example terms confirmed')`.execute(
				tx,
			);
			await sql`select set_config('engine.job', '', true)`.execute(tx);
			await sql`update proposal set status = 'accepted' where id = ${id(508)}`.execute(
				tx,
			);

			const board = await readNextBoard(tx, { partner: "partner_one" });
			assert.partialDeepStrictEqual(
				board.deals.find((deal) => deal.id === id(31)),
				{
					next_date: "2000-01-03",
					next_step: null,
				},
			);
			assert.partialDeepStrictEqual(board.accounts, [
				{ account_client_id: id(16), overdue_deals: 1 },
			]);
			const account = board.accounts.find(
				(row) => row.account_client_id === id(16),
			);
			assert.ok(account);
			const badges = board.deals.filter(
				(deal) =>
					deal.account_client_id === id(16) &&
					deal.operating_state === "active" &&
					deal.attention != null,
			);
			assert.equal(account.attention_deals, badges.length);
			assert.ok(badges.some((deal) => deal.id === id(30)));
			throw rollback;
		}),
		rollback,
	);
});

test("a call follow-up on the board has the item id Home gives it", async () => {
	const rollback = new Error("roll back example call follow-up");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into activity (id, kind, happened_at)
				values (${id(530)}, 'call', '2000-03-01T18:00:00Z')`.execute(tx);
			await sql`insert into activity_about (activity_id, deal_id) values (${id(530)}, ${id(37)})`.execute(
				tx,
			);
			await sql`insert into next_step (id, deal_id, owner_party_id, what, due_on, call_activity_id, call_evidence_quote)
				values (${id(531)}, ${id(37)}, ${id(1)}, 'Example send the call notes', '2000-03-02', ${id(530)}, 'Example quote')`.execute(
				tx,
			);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const {
				rows: [version],
			} = await sql<{ id: number }>`select max(id)::float8 as id from change
				where table_name = 'next_step' and record = jsonb_build_object('id', ${id(531)}::uuid)`.execute(
				tx,
			);
			assert.ok(version);
			assert.deepEqual(
				board.deals.find((deal) => deal.id === id(37))?.open_actions,
				[
					{
						id: id(531),
						owner: "partner_one",
						due_on: "2000-03-02",
						seen_change_id: version.id,
						date_writable: true,
						item_id: `capture_post_call_action:${id(531)}`,
						kind: "call_follow_up",
						description: "Example send the call notes",
					},
				],
			);
			throw rollback;
		}),
		rollback,
	);
});

test("the board never lists a cancelled step", async () => {
	const rollback = new Error("roll back example cancelled steps");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const before = await readNextBoard(tx, { partner: "partner_one" });
			const client = before.deals.find((row) => row.id === id(34))?.client_id;
			await sql`insert into next_step (id, deal_id, party_id, owner_party_id, what, resolution, resolution_reason) values
				(${id(524)}, ${id(37)}, null, ${id(1)}, 'Example check the old record', 'cancelled', 'Example replaced'),
				(${id(525)}, null, ${client}, ${id(1)}, 'Example check the old client', 'cancelled', 'Example replaced')`.execute(
				tx,
			);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const ids = board.deals.flatMap((deal) =>
				deal.open_actions.map((action) => action.id),
			);
			assert.ok(!ids.includes(id(524)) && !ids.includes(id(525)), ids.join());
			throw rollback;
		}),
		rollback,
	);
});

test("List days in phase start at the latest Central entry", async () => {
	const rollback = new Error("roll back example phase returns");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into deal_phase_change (deal_id, happened_at, phase) values
				(${id(34)}, '2025-01-07T05:00:00Z', 'negotiation'),
				(${id(34)}, '2025-01-08T05:00:00Z', 'touring'),
				(${id(34)}, '2025-01-09T05:00:00Z', 'negotiation'),
				(${id(34)}, '2025-01-10T05:00:00Z', 'negotiation')`.execute(tx);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const deal = board.deals.find((row) => row.id === id(34));
			assert.equal(deal?.phase, "negotiation");
			assert.partialDeepStrictEqual(deal?.phase_started_on, {
				negotiation: "2025-01-06",
			});
			assert.partialDeepStrictEqual(deal, { phase_entered_on: "2025-01-08" });
			throw rollback;
		}),
		rollback,
	);
});

test("a deal with no step of its own shows its client's step, check-ins named, when it is the client's only open deal", async () => {
	const rollback = new Error("roll back example client steps");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const before = await readNextBoard(tx, { partner: "partner_one" });
			const clientOf = (deal: number) =>
				before.deals.find((row) => row.id === id(deal))?.client_id;
			await sql`insert into next_step (id, deal_id, party_id, owner_party_id, what, due_on) values
				(${id(520)}, null, ${clientOf(34)}, ${id(1)}, 'Nurture touch — Example Former Clinic. 45-day client cadence.', '2000-02-01'),
				(${id(521)}, null, ${clientOf(31)}, ${id(1)}, 'Example call the doctor', null),
				(${id(522)}, ${id(30)}, null, ${id(1)}, 'Example send the clinic plans', null),
				(${id(523)}, null, ${clientOf(30)}, ${id(2)}, 'Example call the clinic', null)`.execute(
				tx,
			);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const actions = (deal: number) =>
				board.deals.find((row) => row.id === id(deal))?.open_actions;
			const {
				rows: [version],
			} = await sql<{ id: number }>`select max(id)::float8 as id from change
				where table_name = 'next_step' and record = jsonb_build_object('id', ${id(520)}::uuid)`.execute(
				tx,
			);
			assert.ok(version);
			assert.deepEqual(actions(34), [
				{
					id: id(520),
					owner: "partner_one",
					due_on: "2000-02-01",
					item_id: `next_action:${id(520)}`,
					kind: "ordinary",
					description: "Check in with Example Former Clinic (client)",
					client_step: true,
					seen_change_id: version.id,
					date_writable: false,
				},
			]);
			assert.deepEqual(actions(31), []);
			assert.deepEqual(actions(37), []);
			assert.deepEqual(
				actions(30)?.map(({ description }) => description),
				["Example send the clinic plans"],
			);
			const missing = (deal: number) =>
				board.deals.find((row) => row.id === id(deal))?.next_step_required;
			assert.equal(missing(34), false, "a borrowed client step is a next step");
			assert.equal(missing(30), false, "an undated step is a next step");
			assert.equal(
				missing(31),
				true,
				"a client step hidden from the row is not a next step",
			);
			assert.equal(
				missing(37),
				true,
				"a deal with no shown step has no next step",
			);
			assert.ok(board.deals.every((deal) => !("client_actions" in deal)));
			throw rollback;
		}),
		rollback,
	);
});

test("a parked sibling leaves the sole open deal's client step visible on the List and counted by the missing-step shortcut", async () => {
	const rollback = new Error("roll back example parked sibling");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const input = { partner: "partner_one" };
			const before = await readNextBoard(tx, input);
			const client = before.deals.find((deal) => deal.id === id(34))?.client_id;
			assert.ok(client);
			await sql`insert into deal_phase_change (deal_id, happened_at, phase)
				values (${id(34)}, '2025-01-07', 'negotiation')`.execute(tx);
			await sql`insert into deal (id, name, owner_user_id, parking_reason)
				values (${id(530)}, 'Example parked sibling', ${id(1)}, 'client_paused')`.execute(
				tx,
			);
			await sql`insert into deal_party (deal_id, party_id, role)
				values (${id(530)}, ${client}, 'client')`.execute(tx);
			const missingBefore = await readLocalBoardHeadlineRows(
				tx,
				"no-next-step",
			);
			await sql`insert into next_step (id, party_id, owner_party_id, what)
				values (${id(531)}, ${client}, ${id(1)}, 'Example confirm the plans')`.execute(
				tx,
			);

			const { deals } = await readNextBoard(tx, input);
			const active = deals.find((deal) => deal.id === id(34));
			const parked = deals.find((deal) => deal.id === id(530));
			assert.equal(active?.open_actions[0]?.id, id(531));
			assert.equal(active?.open_actions[0]?.client_step, true);
			assert.equal(active?.next_step_required, false);
			assert.deepEqual(parked?.open_actions, []);
			const missingAfter = await readLocalBoardHeadlineRows(tx, "no-next-step");
			assert.equal(
				missingAfter.filter((deal) => deal.open).length,
				missingBefore.filter((deal) => deal.open).length - 1,
			);
			throw rollback;
		}),
		rollback,
	);
});

test("the board and deal page name an old record code in a deal's check-in", async () => {
	const rollback = new Error("roll back example code check-in");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const before = await readNextBoard(tx, { partner: "partner_one" });
			const client = before.deals.find((row) => row.id === id(34));
			assert.ok(client?.client_id);
			await sql`insert into outside_id (source, value, party_id)
				values ('old_system_ref', 'C-0931', ${client.client_id})`.execute(tx);
			await sql`insert into next_step (id, deal_id, owner_party_id, what) values
				(${id(526)}, ${id(34)}, ${id(1)}, 'Relationship touch — C-0931. 60-day client cadence.')`.execute(
				tx,
			);
			const checkIn = `Check in with ${client.client_name} (client)`;
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const deal = board.deals.find((row) => row.id === id(34));
			assert.equal(deal?.next_step, checkIn);
			assert.deepEqual(
				deal?.open_actions.map(({ description }) => description),
				[checkIn],
			);
			const page = await readNextDealDetail(tx, id(34));
			assert.ok(!("error" in page));
			assert.equal(page.next_step, checkIn);
			throw rollback;
		}),
		rollback,
	);
});

test("a deal stays won with its latest close date when it moves to Invoiced", async () => {
	const rollback = new Error("roll back test phase moves");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await sql`insert into deal_phase_change (deal_id, happened_at, phase)
				values (${id(33)}, '2025-04-01T12:00:00Z', 'negotiation'),
					(${id(33)}, '2025-04-03T01:00:00Z', 'closed')`.execute(tx);
			const closed = (await readNextBoardDeals(tx, allBoards, "closed")).find(
				(deal) => deal.id === id(33),
			);
			assert.ok(closed);
			assert.deepEqual(
				[closed.phase, closed.outcome, closed.closed_on],
				["closed", "won", "2025-04-02"],
			);

			await sql`insert into deal_phase_change (deal_id, happened_at, phase)
				values (${id(33)}, '2025-04-08T12:00:00Z', 'invoiced')`.execute(tx);
			const invoiced = (await readNextBoardDeals(tx, allBoards, "closed")).find(
				(deal) => deal.id === id(33),
			);
			assert.ok(invoiced);
			assert.deepEqual(
				[
					invoiced.phase,
					invoiced.outcome,
					invoiced.closed_on,
					invoiced.invoiced_on,
				],
				["invoiced", "won", "2025-04-02", null],
			);
			throw rollback;
		}),
		rollback,
	);
});

test("market and phase edits supersede the imported display values", async () => {
	const rollback = new Error("roll back test edits");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			await tx
				.updateTable("deal")
				.set({ market_id: null })
				.where("id", "=", id(31))
				.execute();
			await sql`insert into deal_phase_change (deal_id, happened_at, phase)
				select ${id(40)}::uuid, max(happened_at) + interval '1 day', 'touring'
				from deal_phase_change where deal_id = ${id(40)}`.execute(tx);

			const deals = await readNextBoardDeals(tx, allBoards);
			assert.equal(deals.find((d) => d.id === id(31))?.market, null);
			assert.equal(deals.find((d) => d.id === id(40))?.phase, "touring");
			assert.deepEqual(await readNextBoardDeals(tx, allBoards, "lost"), []);
			throw rollback;
		}),
		rollback,
	);
});

test("List and Timeline date a copied Prospective Client move and omit the seed date", async () => {
	const copied = id(550);
	const seed = id(551);
	const rollback = new Error("roll back example copied phase moves");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await sql`reset role; set local engine.job = 'old_system';
				insert into phase (slug, label) values ('pending', 'Prospective Client') on conflict do nothing;
				insert into deal (id, name, kind, owner_user_id) values
					(${sql.lit(copied)}, 'Example copied prospect', 'lease', ${sql.lit(id(1))}),
					(${sql.lit(seed)}, 'Example seeded prospect', 'lease', ${sql.lit(id(1))});
				insert into deal_party (deal_id, party_id, role) values
					(${sql.lit(copied)}, ${sql.lit(id(12))}, 'client'),
					(${sql.lit(seed)}, ${sql.lit(id(12))}, 'client');
				alter table deal_phase_change disable trigger stamp_change;
				insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_job, source_event_id) values
					(${sql.lit(copied)}, 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', ${sql.lit(id(552))}),
					(${sql.lit(seed)}, 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', null);
				alter table deal_phase_change enable trigger stamp_change;
				set local role engine_reader;
				set local search_path = next_partner, next, pg_temp`.execute(tx);
			const deals = await readNextBoardDeals(tx, allBoards, "open");
			assert.deepEqual(
				[seed, copied].map(
					(id) => deals.find((d) => d.id === id)?.phase_entered_on,
				),
				[null, "2025-01-01"],
			);
			const board = await readNextBoard(tx, { partner: "partner_one" });
			const pendingSpan = (id: string) =>
				board.deals
					.find((deal) => deal.id === id)
					?.timeline?.phase_spans.find(({ phase }) => phase === "pending");
			assert.equal(pendingSpan(seed)?.from_on, null);
			assert.equal(pendingSpan(copied)?.from_on, "2025-01-01");
			throw rollback;
		}),
		rollback,
	);
});

test("the board shows the same plan as the deal and leaves parked deals out of Timeline", async () => {
	await nextTransaction(connectionString, "read", async (tx) => {
		const board = await readNextBoard(tx, { partner: "partner_one" });
		const active = board.deals.find((deal) => deal.id === id(30));
		const parked = board.deals.find((deal) => deal.id === id(32));
		const detail = await readNextDealDetail(tx, id(30));
		assert.ok("plan" in detail);
		assert.ok(active?.timeline);
		assert.deepEqual(active.timeline.phase_spans, detail.plan.phases);
		assert.equal(
			active.timeline.expected_signing_on,
			detail.plan.expected_signing_on,
		);
		assert.deepEqual(active.timeline.stale, detail.plan.stale);
		assert.ok(active.timeline.rows.length);
		assert.ok(
			active.timeline.rows.every(
				(row) => row.phase === active.phase || row.phase === null,
			),
		);
		assert.equal(parked?.timeline, null);
	});
});

test("batched attention, card attention and unanswered mail match attention.ts across weekday and conversation edge cases", async () => {
	const rollback = new Error("roll back attention parity fixture");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const partnerClient = id(12);
			const partnerEmail = "partner-one@example.test";
			const clientEmail = "counterparty-parity@example.test";
			await sql`insert into party_email (party_id, address, label, is_primary) values
				(${id(1)}, ${partnerEmail}, 'work', true),
				(${partnerClient}, ${clientEmail}, 'work', true)
				on conflict do nothing`.execute(tx);
			await sql`insert into document_kind (slug, label) values ('parity_doc', 'Example doc') on conflict do nothing`.execute(
				tx,
			);

			// Create 5 open deals testing unanswered weekday math (Thu/Fri/Sat/Sun/Mon),
			// conversation matching, auto-replies, pending suggestions, urgent & proposed dates, and overdue invoices.
			const dThu = id(701);
			const dFri = id(702);
			const dSat = id(703);
			const dSun = id(704);
			const dConv = id(705);
			const dDocProp = id(706);
			const dInv = id(707);
			const dealIds = [dThu, dFri, dSat, dSun, dConv, dDocProp, dInv];
			for (const [idx, dId] of dealIds.entries()) {
				await sql`insert into deal (id, name, kind, owner_user_id, created_at)
					values (${dId}, ${`Example parity deal ${idx}`}, 'lease', ${id(1)}, '2025-01-01T12:00:00Z')`.execute(
					tx,
				);
				await sql`insert into deal_party (deal_id, party_id, role)
					values (${dId}, ${partnerClient}, 'client')`.execute(tx);
				await sql`insert into deal_phase_change (deal_id, happened_at, phase)
					values (${dId}, now() - interval '1 day', 'negotiation')`.execute(tx);
				// Give every deal a future open step so rank 3 (No next step) does not mask ranks 4-7.
				await sql`insert into next_step (deal_id, owner_party_id, what, due_on)
					values (${dId}, ${id(1)}, 'Example future step', (now() at time zone 'America/Chicago')::date + 10)`.execute(
					tx,
				);
			}

			// Weekday unanswered emails: 2025-01-02 (Thu), 2025-01-03 (Fri), 2025-01-04 (Sat), 2025-01-05 (Sun)
			// plus dConv: conv-a unanswered (partner replied only on conv-b, and sent an OOO auto-reply on conv-a).
			const mailCases: [
				number,
				string,
				string,
				string | null,
				string,
				string,
			][] = [
				[710, dThu, "2025-01-02T18:00:00Z", null, clientEmail, "Question Thu"],
				[711, dFri, "2025-01-03T18:00:00Z", null, clientEmail, "Question Fri"],
				[712, dSat, "2025-01-04T18:00:00Z", null, clientEmail, "Question Sat"],
				[713, dSun, "2025-01-05T18:00:00Z", null, clientEmail, "Question Sun"],
				[714, dConv, "2025-01-06T18:00:00Z", "conv-a", clientEmail, "Thread A"],
				[
					715,
					dConv,
					"2025-01-06T19:00:00Z",
					"conv-b",
					partnerEmail,
					"Other thread reply",
				],
				[
					716,
					dConv,
					"2025-01-06T20:00:00Z",
					"conv-a",
					partnerEmail,
					"Out of Office: Thread A",
				],
				[
					717,
					dDocProp,
					"2025-01-06T18:00:00Z",
					"conv-c",
					clientEmail,
					"Automatic reply: away",
				],
			];
			for (const [n, dId, at, conv, sender, subject] of mailCases) {
				await sql`insert into activity (id, kind, happened_at, summary)
					values (${id(n)}, 'email', ${at}, ${subject})`.execute(tx);
				await sql`insert into activity_about (activity_id, deal_id)
					values (${id(n)}, ${dId})`.execute(tx);
				await sql`insert into email (activity_id, message_id, conversation_id, sender, subject, body)
					values (${id(n)}, ${`<parity-${n}@example.test>`}, ${conv}, ${sender}, ${subject}, 'Example body')`.execute(
					tx,
				);
			}

			// dDocProp: one superseded proposed doc date and one current proposed doc date.
			await sql`insert into document (id, deal_id, kind, name, bytes, content_type, r2_key, r2_bucket, sha256) values
				(${id(730)}, ${dDocProp}, 'parity_doc', 'Old Draft.pdf', 10, 'application/pdf', 'p/old.pdf', 'deal_documents', ${"a".repeat(64)})`.execute(
				tx,
			);
			await sql`insert into document (id, deal_id, kind, name, bytes, content_type, r2_key, r2_bucket, sha256, version, supersedes_id) values
				(${id(731)}, ${dDocProp}, 'parity_doc', 'Current Draft.pdf', 10, 'application/pdf', 'p/new.pdf', 'deal_documents', ${"b".repeat(64)}, 2, ${id(730)})`.execute(
				tx,
			);
			await sql`insert into critical_date (id, deal_id, kind, due_on, source, document_id) values
				(${id(732)}, ${dDocProp}, 'loi_expiry', (now() at time zone 'America/Chicago')::date + 15, 'Old', ${id(730)}),
				(${id(733)}, ${dDocProp}, 'loi_expiry', (now() at time zone 'America/Chicago')::date + 20, 'New', ${id(731)})`.execute(
				tx,
			);

			// dInv: overdue unpaid commission payment.
			await sql`insert into commission (deal_id, expected, gross) values (${dInv}, 5000, 5000)`.execute(
				tx,
			);
			await sql`insert into commission_payment (deal_id, amount, invoiced_on, due_on)
				values (${dInv}, 5000, '2025-01-01', '2025-01-15')`.execute(tx);

			const board = await readNextBoard(tx, {
				partner: "partner_one",
				include: "all",
			});
			const dealsList = await readNextBoardDeals(tx, allBoards, "open");
			const closedList = await readNextBoardDeals(tx, allBoards, "closed");
			const today = sql`(now() at time zone 'America/Chicago')::date`;
			const expected = await sql<{
				deal_id: string;
				attention: unknown;
				card_attention: unknown;
			}>`
				select d.id as deal_id,
					${dealAttention} as attention,
					case when not state.parked then coalesce(
						(select jsonb_build_object(
							'label', case
								when critical.due = ${today} then 'Date today'
								else concat('Date in ', critical.due - ${today}, 'd')
							end,
							'reason', concat('Critical date due ', critical.due, '.')
						)
						from (select (
							select min(cd.due_on) from critical_date cd
							where cd.deal_id = d.id
								and (cd.status = 'open' or (cd.status = 'proposed' and cd.document_id is null))
								and cd.due_on between ${today} and ${today} + 7
						) as due) critical
						where critical.due is not null),
						case when (select min(waiting.due) from (${unansweredDealMail}) waiting) <= ${today}
							then jsonb_build_object('label', 'Reply due', 'reason', 'Email unanswered · 2d'::text)
						end,
						(select jsonb_build_object('label', 'Date proposed', 'reason', concat('Review ', cd.due_on, ' from ', doc.name, '.'))
							from critical_date cd join document doc on doc.id = cd.document_id
							where cd.deal_id = d.id and ${documentProposal}
							order by cd.due_on, cd.id limit 1)
					) end as card_attention
				from deal d
				join deal_state state on state.deal_id = d.id
				where d.id = any(${dealIds}::uuid[])
			`.execute(tx);

			const expectedById = new Map(expected.rows.map((r) => [r.deal_id, r]));
			for (const dId of [dThu, dFri, dSat, dSun, dConv, dDocProp]) {
				const exp = expectedById.get(dId);
				const card = board.deals.find((d) => d.id === dId);
				const row = dealsList.find((d) => d.id === dId);
				assert.ok(exp && card && row, `missing deal ${dId}`);
				assert.deepEqual(
					card.attention,
					exp.attention,
					`board attention ${dId}`,
				);
				assert.deepEqual(row.attention, exp.attention, `list attention ${dId}`);
				assert.deepEqual(
					card.card_attention,
					exp.card_attention,
					`card_attention ${dId}`,
				);
			}
			// Explicit weekday checks: Thu->Mon(+4), Fri->Tue(+4), Sat->Tue(+3), Sun->Tue(+2), Mon->Wed(+2)
			assert.equal(
				board.deals.find((d) => d.id === dThu)?.attention?.since,
				"2025-01-06",
			);
			assert.equal(
				board.deals.find((d) => d.id === dFri)?.attention?.since,
				"2025-01-07",
			);
			assert.equal(
				board.deals.find((d) => d.id === dSat)?.attention?.since,
				"2025-01-07",
			);
			assert.equal(
				board.deals.find((d) => d.id === dSun)?.attention?.since,
				"2025-01-07",
			);
			assert.equal(
				board.deals.find((d) => d.id === dConv)?.attention?.since,
				"2025-01-08",
			);
			assert.equal(
				board.deals.find((d) => d.id === dDocProp)?.card_attention?.label,
				"Date proposed",
			);
			assert.ok(
				board.deals
					.find((d) => d.id === dDocProp)
					?.card_attention?.reason.includes("Current Draft.pdf"),
			);
			const closedInvBoard = board.closed_deals?.find((d) => d.id === dInv);
			const closedInvList = closedList.find((d) => d.id === dInv);
			assert.deepEqual(
				closedInvBoard?.attention,
				expectedById.get(dInv)?.attention,
			);
			assert.deepEqual(
				closedInvList?.attention,
				expectedById.get(dInv)?.attention,
			);
			assert.equal(closedInvBoard?.attention?.reason, "Invoice overdue");
			throw rollback;
		}),
		rollback,
	);
});

test("batched vendors, client portal URL, readFlaggedBoardDeals and selectDealState preserve exact shapes across workspaces", async () => {
	const rollback = new Error("roll back rich deal parity fixture");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const dealId = id(30);
			const clientId = (await readNextBoardDeals(tx, allBoards)).find(
				(d) => d.id === dealId,
			)?.client_id;
			assert.ok(clientId);
			await sql`insert into role (slug, label, category_of) values
				('vendor_co_role', 'Vendor Co', 'vendor'),
				('vendor_person_role', 'Vendor Person', 'vendor'),
				('market_agent', 'Market Agent', null)
				on conflict do nothing`.execute(tx);
			await sql`insert into party (id, kind, name) values
				(${id(760)}, 'company', 'Example Lender Corp'),
				(${id(761)}, 'person', 'Example Banker With Ext'),
				(${id(762)}, 'person', 'Example Banker No Phone'),
				(${id(763)}, 'person', 'Example Market Broker'),
				(${id(764)}, 'person', 'Example Banker Without Primary')`.execute(tx);
			await sql`insert into party_company (person_id, company_id, started_on)
				values (${id(761)}, ${id(760)}, '2024-01-01')`.execute(tx);
			await sql`insert into party_email (id, party_id, address, label, is_primary, created_at) values
				(${id(771)}, ${id(761)}, 'alternate@example.test', 'work', false, '2025-01-01'),
				(${id(772)}, ${id(761)}, 'banker-ext@example.test', 'work', true, '2025-02-01'),
				(${id(773)}, ${id(764)}, 'later@example.test', 'work', false, '2025-02-01'),
				(${id(775)}, ${id(764)}, 'same-date@example.test', 'work', false, '2025-01-01'),
				(${id(774)}, ${id(764)}, 'fallback@example.test', 'work', false, '2025-01-01')`.execute(
				tx,
			);
			await sql`insert into party_phone (id, party_id, number, extension, label, is_primary, created_at) values
				(${id(771)}, ${id(761)}, '+15125550110', null, 'work', false, '2025-01-01'),
				(${id(772)}, ${id(761)}, '+15125550199', '42', 'work', true, '2025-02-01'),
				(${id(773)}, ${id(764)}, '+15125550113', null, 'work', false, '2025-02-01'),
				(${id(775)}, ${id(764)}, '+15125550112', null, 'work', false, '2025-01-01'),
				(${id(774)}, ${id(764)}, '+15125550111', null, 'work', false, '2025-01-01')`.execute(
				tx,
			);
			await sql`insert into deal_party (deal_id, party_id, role) values
				(${dealId}, ${id(760)}, 'vendor_co_role'),
				(${dealId}, ${id(761)}, 'vendor_person_role'),
				(${dealId}, ${id(762)}, 'vendor_person_role'),
				(${dealId}, ${id(764)}, 'vendor_person_role'),
				(${dealId}, ${id(763)}, 'market_agent')`.execute(tx);
			await sql`insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
				values ('example-portal-parity', ${dealId}, ${clientId}, ${`$2b$12$${"a".repeat(53)}`})`.execute(
				tx,
			);
			await sql`insert into next_step (deal_id, owner_party_id, what, due_on)
				values (${dealId}, ${id(1)}, 'Example overdue parity step', (now() at time zone 'America/Chicago')::date - 2)`.execute(
				tx,
			);

			const board = await readNextBoard(tx, { partner: "partner_one" });
			const boardDeal = board.deals.find((d) => d.id === dealId);
			const unbatchedDeal = await selectNextDealsWithFacts(tx)
				.where("d.id", "=", dealId)
				.executeTakeFirstOrThrow();
			const singleState = await selectDealState(tx)
				.where("d.id", "=", dealId)
				.executeTakeFirstOrThrow();

			assert.ok(boardDeal);
			assert.equal(singleState.id, dealId);
			assert.equal(singleState.phase, boardDeal.phase);
			assert.deepEqual(boardDeal.vendors, unbatchedDeal.vendors);
			const vendors = boardDeal.vendors as {
				party_id: string;
				contact: { phone: string | null; email: string | null } | null;
				company: { name: string } | null;
			}[];
			const noPhone = vendors.find((v) => v.party_id === id(762));
			assert.equal(noPhone?.contact?.phone, null);
			assert.equal(noPhone?.company, null);
			const withExt = vendors.find((v) => v.party_id === id(761));
			assert.equal(withExt?.contact?.phone, "+15125550199 x42");
			assert.equal(withExt?.contact?.email, "banker-ext@example.test");
			assert.equal(withExt?.company?.name, "Example Lender Corp");
			const fallback = vendors.find((v) => v.party_id === id(764));
			assert.equal(fallback?.contact?.phone, "+15125550111");
			assert.equal(fallback?.contact?.email, "fallback@example.test");
			assert.equal(boardDeal.market_agent, "Example Market Broker");
			assert.ok(
				boardDeal.client_portal_url?.endsWith("/example-portal-parity"),
			);

			// Verify readFlaggedBoardDeals across scopes and owner filter.
			const allFlagged = await readFlaggedBoardDeals(tx, allBoards);
			const dellFlagged = await readFlaggedBoardDeals(tx, allBoards, "dell");
			const teamFlagged = await readFlaggedBoardDeals(tx, {
				workspace: "team",
				account: null,
			});
			assert.ok(allFlagged.length > 0);
			assert.ok(dellFlagged.every((d) => d.owner === "dell"));
			assert.deepEqual(
				dellFlagged.map((d) => d.id).sort(),
				allFlagged
					.filter((d) => d.owner === "dell")
					.map((d) => d.id)
					.sort(),
			);
			const headlineFlagged = await readLocalBoardHeadlineRows(tx, "flagged");
			assert.deepEqual(
				headlineFlagged.map((d) => d.owner).sort(),
				teamFlagged.map((d) => d.owner).sort(),
			);
			const headlineAll = await readLocalBoardHeadlineRows(tx, "all");
			assert.ok(headlineAll.length > 0);

			// Verify national account attention_deals is identical across team, national_account and all workspaces.
			const teamBoard = await readNextBoard(tx, {
				partner: "partner_one",
				workspace: "team",
			});
			const natBoard = await readNextBoard(tx, {
				partner: "partner_one",
				workspace: "national_account",
			});
			assert.deepEqual(teamBoard.accounts, board.accounts);
			assert.deepEqual(natBoard.accounts, board.accounts);
			throw rollback;
		}),
		rollback,
	);
});

test("deferred boards preserve every card and national account count and only plan for forecast attention", async (t) => {
	const fixture = copyTest();
	t.after(fixture.cleanup);
	await seedBoard(fixture);
	const forecastAccount = id(780);
	const forecastLocation = id(781);
	const forecastDeal = id(782);
	await nextTransaction(fixture.connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: "partner_one" });
		await sql`insert into phase (slug, label) values ('research', 'Research') on conflict do nothing`.execute(
			tx,
		);
		await sql`insert into role (slug, label) values ('client', 'Client'), ('national_account', 'National account') on conflict do nothing`.execute(
			tx,
		);
		await sql`insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing`.execute(
			tx,
		);
		await sql`insert into typical_length (deal_kind, todo, days) values
			('lease', 'before_research', 7),
			('lease', 'representation', 7),
			('lease', 'requirements', 7),
			('lease', 'market_survey', 7),
			('lease', 'tour_notes', 12),
			('lease', 'loi_submission', 14),
			('lease', 'loi_grid', 21),
			('lease', 'business_terms', 20),
			('lease', 'contract_draft', 10),
			('lease', 'attorney_comments', 21),
			('lease', 'legal_review', 10),
			('lease', 'ti_scope', 14),
			('lease', 'executed_lease', 14),
			('lease', 'commencement_letter', 10)
			on conflict do nothing`.execute(tx);
		await sql`insert into party (id, kind, name, how_found) values
			(${forecastAccount}, 'company', 'Example Forecast Brand', null),
			(${forecastLocation}, 'company', 'Example Forecast Location', 'referral')`.execute(
			tx,
		);
		await sql`insert into party_role (party_id, role) values
			(${forecastAccount}, 'national_account'),
			(${forecastLocation}, 'client')`.execute(tx);
		await sql`insert into national_account (party_id) values (${forecastAccount})`.execute(
			tx,
		);
		await sql`insert into client (party_id) values (${forecastLocation})`.execute(
			tx,
		);
		await sql`insert into client_brand (location_id, brand_id, started_on)
			values (${forecastLocation}, ${forecastAccount}, (now() at time zone 'America/Chicago')::date - 1)`.execute(
			tx,
		);
		await sql`insert into deal (id, name, kind, owner_user_id, created_at)
			values (${forecastDeal}, 'Example forecast-only lease', 'lease', ${id(1)}, now())`.execute(
			tx,
		);
		await sql`insert into deal_party (deal_id, party_id, role)
			values (${forecastDeal}, ${forecastLocation}, 'client')`.execute(tx);
		await sql`insert into deal_phase_change (deal_id, phase, happened_at)
			values (${forecastDeal}, 'research', now() - interval '1 day')`.execute(
			tx,
		);
		await sql`insert into next_step (deal_id, owner_party_id, what, due_on)
			values (${forecastDeal}, ${id(1)}, 'Example future step', (now() at time zone 'America/Chicago')::date + 10)`.execute(
			tx,
		);
		await sql`insert into critical_date (deal_id, kind, due_on, source)
			values (${forecastDeal}, 'lease_commencement', (now() at time zone 'America/Chicago')::date + 40, 'Example lease')`.execute(
			tx,
		);
		await sql`update critical_date set status = 'open'
			where deal_id = ${forecastDeal} and kind = 'lease_commencement'`.execute(
			tx,
		);

		await sql`insert into critical_date (deal_id, kind, due_on, source)
			values (${id(30)}, 'lease_commencement', (now() at time zone 'America/Chicago')::date, 'Example other lease')`.execute(
			tx,
		);
		await sql`update critical_date set status = 'open' where deal_id = ${id(30)}`.execute(
			tx,
		);
		await sql`insert into critical_date (deal_id, kind, due_on, source)
			values (${id(32)}, 'lease_commencement', (now() at time zone 'America/Chicago')::date + 40, 'Example parked lease')`.execute(
			tx,
		);
		await sql`update critical_date set status = 'open' where deal_id = ${id(32)}`.execute(
			tx,
		);
	});

	const tracked = new URL(fixture.connectionString);
	tracked.searchParams.set("options", "-c track_functions=all");
	await nextPartnerRead(tracked.href, "partner_one", async (tx) => {
		const openRows = await readNextBoardDeals(tx, allBoards, "open");
		const rawDeal = openRows.find((d) => d.id === forecastDeal);
		assert.ok(rawDeal, "forecast deal must appear in open board deals");
		assert.equal(
			rawDeal.attention,
			null,
			"fixture deal must have no concrete SQL attention",
		);
		assert.equal(
			openRows.find((deal) => deal.id === id(30))?.attention?.reason,
			"Date due within 7d",
		);
		const query = boardReadQuery(tx, allBoards, "open", undefined, true);
		assert.doesNotMatch(query.compile().sql, /board_timeline_steps/);
	});

	const calls = async () => {
		await fixture.db.query("select pg_stat_clear_snapshot()");
		const { rows } = await fixture.db.query<{ calls: number }>(
			"select calls::int from pg_stat_user_functions where schemaname = 'next' and funcname = 'workflow_plan_for_deal'",
		);
		return rows[0]?.calls ?? 0;
	};
	for (const workspace of ["all", "team", "national_account"] as const) {
		const read = (defer_timeline: boolean) =>
			nextPartnerRead(tracked.href, "partner_one", async (tx) => {
				const board = await readNextBoard(tx, {
					partner: "partner_one",
					workspace,
					defer_timeline,
				});
				await sql`select pg_stat_force_next_flush()`.execute(tx);
				return board;
			});
		const before = await calls();
		const full = await read(false);
		const middle = await calls();
		const deferred = await read(true);
		const after = await calls();

		assert.ok(full.deals.some((deal) => deal.timeline));
		const { timeline_available, ...deferredBoard } = deferred;
		assert.equal(timeline_available, true, workspace);
		assert.equal(
			JSON.stringify(deferredBoard),
			JSON.stringify({
				...full,
				deals: full.deals.map((deal) => ({ ...deal, timeline: null })),
			}),
			workspace,
		);
		assert.equal(
			deferred.accounts.find(
				(account) => account.account_client_id === forecastAccount,
			)?.attention_deals,
			1,
			workspace,
		);
		const forecastCard = deferred.deals.find(
			(deal) => deal.id === forecastDeal,
		);
		if (workspace === "team") assert.equal(forecastCard, undefined);
		else
			assert.match(forecastCard?.attention?.reason ?? "", /^On pace to miss /);
		assert.ok(after - middle < middle - before, workspace);
		assert.equal(after - middle, 1, workspace);
		const fullBytes = Buffer.byteLength(JSON.stringify(full));
		const deferredBytes = Buffer.byteLength(JSON.stringify(deferred));
		assert.ok(deferredBytes < fullBytes, workspace);
		t.diagnostic(
			`${workspace}: workflow calls ${middle - before} → ${after - middle}, JSON bytes ${fullBytes} → ${deferredBytes}`,
		);
	}
});

test("default board read returns open deals with lightweight closed counts and skips archived cohorts; include=closed/lost/all match full parity", async () => {
	await nextPartnerRead(connectionString, "partner_one", async (tx) => {
		const account = id(16);
		for (const scope of [
			allBoards,
			{ workspace: "team", account: null },
			{ workspace: "national_account", account: null },
			{ workspace: "national_account", account },
		] satisfies Scope[]) {
			const input = {
				partner: "partner_one",
				workspace: scope.workspace,
				account_client_id: scope.account,
			};
			const full = await readNextBoard(tx, {
				...input,
				include: "all",
			});
			const openOnly = await readNextBoard(tx, input);
			const closedOnly = await readNextBoard(tx, {
				...input,
				include: "closed",
			});
			const lostOnly = await readNextBoard(tx, {
				...input,
				include: "lost",
			});

			assert.deepEqual(
				openOnly.deals,
				full.deals,
				`${scope.workspace} open deals match include=all`,
			);
			assert.deepEqual(
				openOnly.accounts,
				full.accounts,
				`${scope.workspace} accounts match include=all`,
			);
			assert.equal(
				openOnly.closed_deals,
				undefined,
				`${scope.workspace} default open read omits closed_deals`,
			);
			assert.equal(
				openOnly.lost_deals,
				undefined,
				`${scope.workspace} default open read omits lost_deals`,
			);
			const expectedByOwner: Record<string, number> = {};
			for (const deal of full.closed_deals ?? []) {
				if (deal.owner) {
					expectedByOwner[deal.owner] = (expectedByOwner[deal.owner] ?? 0) + 1;
				}
			}
			assert.deepEqual(
				openOnly.closed_counts,
				{
					all: (full.closed_deals ?? []).length,
					by_owner: expectedByOwner,
				},
				`${scope.workspace} lightweight closed_counts match include=all`,
			);

			assert.deepEqual(
				closedOnly.deals,
				[],
				`${scope.workspace} include=closed skips open deals`,
			);
			assert.deepEqual(
				closedOnly.closed_deals,
				full.closed_deals,
				`${scope.workspace} include=closed matches include=all`,
			);
			assert.equal(
				closedOnly.lost_deals,
				undefined,
				`${scope.workspace} include=closed omits lost_deals`,
			);
			assert.deepEqual(
				closedOnly.accounts,
				[],
				`${scope.workspace} include=closed skips accounts`,
			);

			assert.deepEqual(
				lostOnly.deals,
				[],
				`${scope.workspace} include=lost skips open deals`,
			);
			assert.equal(
				lostOnly.closed_deals,
				undefined,
				`${scope.workspace} include=lost omits closed_deals`,
			);
			assert.deepEqual(
				lostOnly.lost_deals,
				full.lost_deals,
				`${scope.workspace} include=lost matches include=all`,
			);
			assert.deepEqual(
				lostOnly.accounts,
				[],
				`${scope.workspace} include=lost skips accounts`,
			);
		}

		const openSql = boardReadQuery(
			tx,
			{ workspace: "team", account: null },
			"open",
		).compile().sql;
		assert.doesNotMatch(
			openSql,
			/"closed_deals"|"lost_deals"/,
			"open-only boardReadQuery SQL does not compute closed_deals or lost_deals",
		);
	});
});

test("board client_portal_url prefers active portal website releases and falls back to active legacy websites", async () => {
	const rollback = new Error("roll back portal website board fixture");
	const portalOrigin = "https://portal.example.test";
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const owner = id(1);
			const client = id(10);
			const dealWithRedirect = id(790);
			const dealWithoutRedirect = id(791);
			const dealWithdrawn = id(792);
			const dealLegacyOnly = id(793);
			const releaseWithRedirect = id(794);
			const redirectId = id(795);
			const releaseWithoutRedirect = id(796);
			const releaseWithdrawn = id(797);
			const disabledRedirectId = id(798);
			const hash = `$2b$12$${"a".repeat(53)}`;

			await sql`insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing`.execute(
				tx,
			);
			await sql`insert into phase (slug, label) values ('negotiation', 'Negotiation') on conflict do nothing`.execute(
				tx,
			);
			await sql`insert into deal (id, name, kind, owner_user_id) values
				(${dealWithRedirect}, 'Example portal redirect deal', 'lease', ${owner}),
				(${dealWithoutRedirect}, 'Example portal release deal', 'lease', ${owner}),
				(${dealWithdrawn}, 'Example portal withdrawn deal', 'lease', ${owner}),
				(${dealLegacyOnly}, 'Example legacy only deal', 'lease', ${owner})`.execute(
				tx,
			);
			await sql`insert into deal_party (deal_id, party_id, role) values
				(${dealWithRedirect}, ${client}, 'client'),
				(${dealWithoutRedirect}, ${client}, 'client'),
				(${dealWithdrawn}, ${client}, 'client'),
				(${dealLegacyOnly}, ${client}, 'client')`.execute(tx);
			await sql`insert into deal_phase_change (deal_id, phase, happened_at) values
				(${dealWithRedirect}, 'negotiation', '2025-02-01T12:00:00Z'),
				(${dealWithoutRedirect}, 'negotiation', '2025-02-01T12:00:00Z'),
				(${dealWithdrawn}, 'negotiation', '2025-02-01T12:00:00Z'),
				(${dealLegacyOnly}, 'negotiation', '2025-02-01T12:00:00Z')`.execute(tx);
			await sql`insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at) values
				('example-portal-redirect', ${dealWithRedirect}, ${client}, ${hash}, now()),
				('example-portal-direct', ${dealWithoutRedirect}, ${client}, ${hash}, now()),
				('example-portal-withdrawn', ${dealWithdrawn}, ${client}, ${hash}, now()),
				('example-legacy-fallback', ${dealLegacyOnly}, ${client}, ${hash}, null)`.execute(
				tx,
			);
			await sql`insert into deal_client_website_revision (slug, revision) values
				('example-portal-redirect', 1),
				('example-portal-direct', 1),
				('example-portal-withdrawn', 1)`.execute(tx);
			await sql`update deal_client_website_revision set published_at = now()
				where slug in ('example-portal-redirect', 'example-portal-direct', 'example-portal-withdrawn')`.execute(
				tx,
			);
			await sql`insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by, withdrawn_at) values
				(${releaseWithRedirect}, ${dealWithRedirect}, 'website_revision', 'example-portal-redirect', 1, ${owner}, null),
				(${releaseWithoutRedirect}, ${dealWithoutRedirect}, 'website_revision', 'example-portal-direct', 1, ${owner}, null),
				(${releaseWithdrawn}, ${dealWithdrawn}, 'website_revision', 'example-portal-withdrawn', 1, ${owner}, now())`.execute(
				tx,
			);
			await sql`insert into portal_release (deal_id, kind, subject_id, released_by) values
				(${dealLegacyOnly}, 'deal_summary', ${dealLegacyOnly}, ${owner})`.execute(
				tx,
			);
			await sql`insert into portal_website_redirect (id, deal_id, disabled_at) values
				(${redirectId}, ${dealWithRedirect}, null),
				(${disabledRedirectId}, ${dealWithoutRedirect}, now())`.execute(tx);

			await sql`reset role`.execute(tx);
			await sql`set local role engine_reader`.execute(tx);
			await sql`set local search_path = next_partner, next, pg_temp`.execute(
				tx,
			);

			const board = await readNextBoard(
				tx,
				{ partner: "partner_one" },
				portalOrigin,
			);
			const urlOf = (dealId: string) =>
				board.deals.find((d) => d.id === dealId)?.client_portal_url;
			assert.equal(urlOf(dealWithRedirect), `${portalOrigin}/w/${redirectId}`);
			assert.equal(
				urlOf(dealWithoutRedirect),
				`${portalOrigin}/w/${releaseWithoutRedirect}`,
			);
			assert.equal(urlOf(dealWithdrawn), null);
			assert.equal(
				urlOf(dealLegacyOnly),
				"https://share.doctorcre.com/example-legacy-fallback",
			);

			const withoutOrigin = await readNextBoard(tx, { partner: "partner_one" });
			const withoutOriginUrlOf = (dealId: string) =>
				withoutOrigin.deals.find((d) => d.id === dealId)?.client_portal_url;
			assert.equal(withoutOriginUrlOf(dealWithRedirect), null);
			assert.equal(
				withoutOriginUrlOf(dealLegacyOnly),
				"https://share.doctorcre.com/example-legacy-fallback",
			);

			throw rollback;
		}),
		rollback,
	);
});

test("board and deal detail share identical signed representation agreement step_evidence", async () => {
	const rollback = new Error("roll back signed agreement parity fixture");
	await assert.rejects(
		nextTransaction(connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "partner_one" });
			const joe = id(450);
			const dell = id(2);
			const client = id(10);
			const dealDirect = id(801);
			const dealMailedOwn = id(802);
			const dealMailedOther = id(803);
			const dealNonSigned = id(804);
			const dealDedupEarlierMail = id(805);
			const dealDedupLaterMail = id(806);
			const dealAttachmentHolder = id(807);
			const parityDeals = [
				dealDirect,
				dealMailedOwn,
				dealMailedOther,
				dealNonSigned,
				dealDedupEarlierMail,
				dealDedupLaterMail,
			];

			const docDirectEarly = id(811);
			const docDirectLate = id(812);
			const docMailOwn = id(813);
			const docMailOther = id(814);
			const docNonSignedDraft = id(815);
			const docNonSignedOther = id(816);
			const docDedupEarlier = id(817);
			const docDedupLater = id(818);

			const mailOwn = id(821);
			const mailOther = id(822);
			const mailNonSigned = id(823);
			const mailDedupEarlier = id(824);
			const mailDedupLater = id(825);

			await sql`insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing`.execute(
				tx,
			);
			await sql`insert into phase (slug, label) values ('research', 'Research') on conflict do nothing`.execute(
				tx,
			);
			await sql`insert into document_kind (slug, label) values
				(${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 'Signed representation agreement'),
				('representation_agreement', 'Representation agreement'),
				('other', 'Other')
				on conflict do nothing`.execute(tx);
			await sql`insert into deal (id, name, kind, owner_user_id) values
				(${dealDirect}, 'Example Direct Signed ERA', 'lease', ${joe}),
				(${dealMailedOwn}, 'Example Own Mail Signed ERA', 'lease', ${joe}),
				(${dealMailedOther}, 'Example Other Mail Signed ERA', 'lease', ${joe}),
				(${dealNonSigned}, 'Example Non-Signed Docs', 'lease', ${joe}),
				(${dealDedupEarlierMail}, 'Example Dedup Earlier Mail ERA', 'lease', ${joe}),
				(${dealDedupLaterMail}, 'Example Dedup Later Mail ERA', 'lease', ${joe}),
				(${dealAttachmentHolder}, 'Example Attachment Holder', 'lease', ${joe})`.execute(
				tx,
			);
			await sql`insert into deal_party (deal_id, party_id, role) values
				(${dealDirect}, ${client}, 'client'),
				(${dealMailedOwn}, ${client}, 'client'),
				(${dealMailedOther}, ${client}, 'client'),
				(${dealNonSigned}, ${client}, 'client'),
				(${dealDedupEarlierMail}, ${client}, 'client'),
				(${dealDedupLaterMail}, ${client}, 'client')`.execute(tx);
			await sql`insert into deal_phase_change (deal_id, phase, happened_at) values
				(${dealDirect}, 'research', '2025-01-10T15:00:00Z'),
				(${dealMailedOwn}, 'research', '2025-01-10T15:00:00Z'),
				(${dealMailedOther}, 'research', '2025-01-10T15:00:00Z'),
				(${dealNonSigned}, 'research', '2025-01-10T15:00:00Z'),
				(${dealDedupEarlierMail}, 'research', '2025-01-10T15:00:00Z'),
				(${dealDedupLaterMail}, 'research', '2025-01-10T15:00:00Z'),
				(${dealAttachmentHolder}, 'research', '2025-01-10T15:00:00Z')`.execute(
				tx,
			);
			await sql`insert into document (id, name, r2_key, deal_id, kind, version, content_type, sha256, bytes, created_at) values
				(${docDirectLate}, 'Example Replacement ERA.pdf', 'example/parity-direct-late', ${dealDirect}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('1', 64), 12, '2025-05-04T18:00:00Z'),
				(${docDirectEarly}, 'Example Direct ERA.pdf', 'example/parity-direct-early', ${dealDirect}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('2', 64), 12, '2025-03-05T03:00:00Z'),
				(${docMailOwn}, 'Example Own Mail ERA.pdf', 'example/parity-mail-own', ${dealAttachmentHolder}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('3', 64), 12, '2025-04-20T18:00:00Z'),
				(${docMailOther}, 'Example Other Mail ERA.pdf', 'example/parity-mail-other', ${dealAttachmentHolder}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('4', 64), 12, '2025-04-21T18:00:00Z'),
				(${docNonSignedDraft}, 'Example Draft ERA.pdf', 'example/parity-draft', ${dealNonSigned}, 'representation_agreement', 1, 'application/pdf', repeat('5', 64), 12, '2025-03-07T18:00:00Z'),
				(${docNonSignedOther}, 'Example Other Signed ERA.pdf', 'example/parity-other', ${dealNonSigned}, 'other', 1, 'application/pdf', repeat('6', 64), 12, '2025-03-07T18:00:00Z'),
				(${docDedupEarlier}, 'Example Earlier Mail Dedup ERA.pdf', 'example/parity-dedup-earlier', ${dealDedupEarlierMail}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('7', 64), 12, '2025-05-01T18:00:00Z'),
				(${docDedupLater}, 'Example Later Mail Dedup ERA.pdf', 'example/parity-dedup-later', ${dealDedupLaterMail}, ${SIGNED_REPRESENTATION_AGREEMENT_KIND}, 1, 'application/pdf', repeat('8', 64), 12, '2025-03-04T03:00:00Z')`.execute(
				tx,
			);
			await sql`insert into activity (id, kind, happened_at) values
				(${mailOwn}, 'email', '2025-03-09T04:00:00Z'),
				(${mailOther}, 'email', '2025-03-11T16:00:00Z'),
				(${mailNonSigned}, 'email', '2025-03-08T16:00:00Z'),
				(${mailDedupEarlier}, 'email', '2025-03-09T04:00:00Z'),
				(${mailDedupLater}, 'email', '2025-05-10T18:00:00Z')`.execute(tx);
			await sql`insert into email (activity_id, message_id, sender, subject, body) values
				(${mailOwn}, 'example-parity-own', 'client@example.test', 'Example signed', 'Example'),
				(${mailOther}, 'example-parity-other', 'client@example.test', 'Example signed', 'Example'),
				(${mailNonSigned}, 'example-parity-non-signed', 'client@example.test', 'Example draft', 'Example'),
				(${mailDedupEarlier}, 'example-parity-dedup-earlier', 'client@example.test', 'Example signed', 'Example'),
				(${mailDedupLater}, 'example-parity-dedup-later', 'client@example.test', 'Example signed', 'Example')`.execute(
				tx,
			);
			await sql`insert into activity_about (activity_id, deal_id) values
				(${mailOwn}, ${dealMailedOwn}),
				(${mailOther}, ${dealMailedOther}),
				(${mailNonSigned}, ${dealNonSigned}),
				(${mailDedupEarlier}, ${dealDedupEarlierMail}),
				(${mailDedupLater}, ${dealDedupLaterMail})`.execute(tx);
			await sql`insert into email_document (email_activity_id, document_id) values
				(${mailOwn}, ${docMailOwn}),
				(${mailOther}, ${docMailOther}),
				(${mailNonSigned}, ${docNonSignedDraft}),
				(${mailNonSigned}, ${docNonSignedOther}),
				(${mailDedupEarlier}, ${docDedupEarlier}),
				(${mailDedupLater}, ${docDedupLater})`.execute(tx);

			await sql`set local engine.job = 'mail_capture'`.execute(tx);
			await sql`set local engine.user_id = ${sql.lit(joe)}`.execute(tx);
			await sql`insert into email_mailbox (activity_id, user_id) values
				(${mailOwn}, ${joe}),
				(${mailNonSigned}, ${joe}),
				(${mailDedupEarlier}, ${joe}),
				(${mailDedupLater}, ${joe})`.execute(tx);
			await sql`set local engine.user_id = ${sql.lit(dell)}`.execute(tx);
			await sql`insert into email_mailbox (activity_id, user_id) values
				(${mailOther}, ${dell})`.execute(tx);

			const expectedFor = {
				joe: {
					[dealDirect]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDirectEarly,
							occurred_on: "2025-03-04",
							detail: "Example Direct ERA.pdf",
						},
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDirectLate,
							occurred_on: "2025-05-04",
							detail: "Example Replacement ERA.pdf",
						},
					],
					[dealMailedOwn]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docMailOwn,
							occurred_on: "2025-03-08",
							detail: "Example Own Mail ERA.pdf",
						},
					],
					[dealMailedOther]: [],
					[dealNonSigned]: [],
					[dealDedupEarlierMail]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDedupEarlier,
							occurred_on: "2025-03-08",
							detail: "Example Earlier Mail Dedup ERA.pdf",
						},
					],
					[dealDedupLaterMail]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDedupLater,
							occurred_on: "2025-03-03",
							detail: "Example Later Mail Dedup ERA.pdf",
						},
					],
				},
				dell: {
					[dealDirect]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDirectEarly,
							occurred_on: "2025-03-04",
							detail: "Example Direct ERA.pdf",
						},
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDirectLate,
							occurred_on: "2025-05-04",
							detail: "Example Replacement ERA.pdf",
						},
					],
					[dealMailedOwn]: [],
					[dealMailedOther]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docMailOther,
							occurred_on: "2025-03-11",
							detail: "Example Other Mail ERA.pdf",
						},
					],
					[dealNonSigned]: [],
					[dealDedupEarlierMail]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDedupEarlier,
							occurred_on: "2025-05-01",
							detail: "Example Earlier Mail Dedup ERA.pdf",
						},
					],
					[dealDedupLaterMail]: [
						{
							todo_key: "representation",
							source_kind: "signed_agreement",
							source_id: docDedupLater,
							occurred_on: "2025-03-03",
							detail: "Example Later Mail Dedup ERA.pdf",
						},
					],
				},
			} as const;

			await sql`reset role`.execute(tx);
			await sql`set local role engine_reader`.execute(tx);
			await sql`set local search_path = next_partner, next, pg_temp`.execute(
				tx,
			);

			for (const [slug, viewerId] of [
				["joe", joe],
				["dell", dell],
			] as const) {
				await sql`select set_config('engine.job', '', true), set_config('engine.user_id', ${viewerId}, true)`.execute(
					tx,
				);
				const rawBoard = await boardReadQuery(
					tx,
					allBoards,
					"open",
				).executeTakeFirstOrThrow();
				const board = await readNextBoard(tx, { partner: slug });

				for (const dealId of parityDeals) {
					const boardRawDeal = rawBoard.deals.find(
						(deal) => deal.id === dealId,
					);
					assert.ok(
						boardRawDeal?.timeline_facts,
						`${slug} board facts ${dealId}`,
					);
					const detailFacts = await planFactsOf(
						tx,
						sql.val(dealId),
						sql.val("lease"),
					).executeTakeFirstOrThrow();
					const boardSigned = boardRawDeal.timeline_facts.step_evidence.filter(
						(row) => row.source_kind === "signed_agreement",
					);
					const detailSigned = detailFacts.step_evidence.filter(
						(row) => row.source_kind === "signed_agreement",
					);
					assert.deepEqual(
						boardSigned,
						detailSigned,
						`${slug} board vs detail signed_agreement step_evidence (${dealId})`,
					);
					assert.deepEqual(
						boardSigned,
						expectedFor[slug][dealId],
						`${slug} expected signed_agreement step_evidence (${dealId})`,
					);

					const boardDeal = board.deals.find((deal) => deal.id === dealId);
					const detail = await readNextDealDetail(tx, dealId);
					assert.ok("plan" in detail);
					const boardRep = boardDeal?.timeline?.rows.find(
						(row) => row.kind === "todo" && row.id === "representation",
					);
					const detailRep = detail.plan.rows.find(
						(row) => row.kind === "todo" && row.id === "representation",
					);
					assert.deepEqual(
						boardRep,
						detailRep,
						`${slug} board vs detail representation todo (${dealId})`,
					);
				}
			}

			const explainResult = await sql<{ "QUERY PLAN": { Plan: PlanNode }[] }>`
				explain (analyze, format json) ${boardReadQuery(tx, allBoards, "open")}`.execute(
				tx,
			);
			const boardPlan = explainResult.rows[0]?.["QUERY PLAN"][0]?.Plan;
			assert.ok(boardPlan);
			const signedCteScans = planNodes(boardPlan).filter(
				(node) => node["CTE Name"] === "board_signed_agreements",
			);
			assert.ok(
				signedCteScans.length > 0 &&
					signedCteScans.every((node) => node["Actual Loops"] <= 1),
				"board_signed_agreements must remain a set-based materialized CTE",
			);

			throw rollback;
		}),
		rollback,
	);
});
