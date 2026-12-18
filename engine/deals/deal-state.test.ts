import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readDocPaths } from "../doc-ontology.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { readNextBoardWithHeadline } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [joe, open, parked, won, lost, overlay, unplaced, client] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
	id(7),
	id(8),
] as const;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values ('${joe}', 'person', 'Example Joe', null),
			('${client}', 'company', 'Example client', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		set local engine.user_id = '${joe}';
		insert into phase (slug, label) values ('research', 'Research'), ('legal', 'Legal'),
			('closed', 'Closed'), ('dead', 'Lost'), ('invoiced', 'Invoiced') on conflict do nothing;
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${open}', 'Example open deal', '${joe}', null),
			('${parked}', 'Example parked deal', '${joe}', 'client_paused'),
			('${won}', 'Example won deal', '${joe}', null),
			('${lost}', 'Example lost deal', '${joe}', null),
			('${overlay}', 'Example imported deal', '${joe}', null),
			('${unplaced}', 'Example unplaced deal', '${joe}', null);
		insert into deal_party (deal_id, party_id, role)
			select id, '${client}', 'client' from deal where id <> '${unplaced}';
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, reason) values
			('${parked}', 'research', now(), now(), null),
			('${won}', 'closed', '2026-01-03T04:00Z', '2026-01-04T13:00Z', null),
			('${won}', 'invoiced', '2026-01-05T13:00Z', '2026-01-06T13:00Z', null),
			('${lost}', 'dead', '2026-01-06T04:00Z', '2026-01-07T13:00Z', 'Example lost'),
			('${overlay}', 'closed', '2026-01-08T13:00Z', '2026-01-09T13:00Z', null);
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on) values
			('${overlay}', 'legal', '2026-01-08T13:00Z', 'lost', '2025-12-20');
		insert into imported_deal_invoiced values ('${won}', '2026-01-07');
		set local engine.job = '';
		set local engine.user_id = '${joe}';
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${open}', 'research', '2026-01-03T01:00Z');
		commit;`);
});

after(cleanup);

test("deal_state preserves board phase, outcome and dates including an imported overlay", async () => {
	const { rows } =
		await db.query(`select deal_id, phase, outcome, closed_on::text, invoiced_on::text,
		cohort, parked, phase_source, phase_entered_on::text, phase_entry_basis
		from deal_state order by deal_id`);
	assert.deepEqual(rows, [
		{
			deal_id: open,
			phase: "research",
			outcome: null,
			closed_on: null,
			invoiced_on: null,
			cohort: "open",
			parked: false,
			phase_source: "native",
			phase_entered_on: "2026-01-02",
			phase_entry_basis: "recorded_move",
		},
		{
			deal_id: parked,
			phase: "research",
			outcome: null,
			closed_on: null,
			invoiced_on: null,
			cohort: "open",
			parked: true,
			phase_source: "imported",
			phase_entered_on: null,
			phase_entry_basis: "seeded_unknown",
		},
		{
			deal_id: won,
			phase: "invoiced",
			outcome: "won",
			closed_on: "2026-01-02",
			invoiced_on: "2026-01-07",
			cohort: "closed_won",
			parked: false,
			phase_source: "imported",
			phase_entered_on: "2026-01-05",
			phase_entry_basis: "imported_history",
		},
		{
			deal_id: lost,
			phase: "dead",
			outcome: "lost",
			closed_on: "2026-01-05",
			invoiced_on: null,
			cohort: "lost",
			parked: false,
			phase_source: "imported",
			phase_entered_on: "2026-01-05",
			phase_entry_basis: "imported_history",
		},
		{
			deal_id: overlay,
			phase: "legal",
			outcome: "lost",
			closed_on: "2025-12-20",
			invoiced_on: null,
			cohort: "lost",
			parked: false,
			phase_source: "imported",
			phase_entered_on: "2026-01-08",
			phase_entry_basis: "imported_history",
		},
		{
			deal_id: unplaced,
			phase: null,
			outcome: null,
			closed_on: null,
			invoiced_on: null,
			cohort: "open",
			parked: false,
			phase_source: "native",
			phase_entered_on: null,
			phase_entry_basis: "seeded_unknown",
		},
	]);
});

test("board detail and Ontology agree on the current state and count only active open work", async () => {
	await nextPartnerRead(connectionString, "joe", async (tx) => {
		const { board, headline } = await readNextBoardWithHeadline(tx, {
			partner: "joe",
			workspace: "team",
			include: "all",
		});
		assert.equal(headline.count, 1);
		assert.deepEqual(board.deals.map(({ id }) => id).sort(), [open, parked]);
		assert.deepEqual(
			board.closed_deals?.map(({ id }) => id),
			[won],
		);
		assert.deepEqual(board.lost_deals?.map(({ id }) => id).sort(), [
			lost,
			overlay,
		]);
		assert.equal(board.deals.find(({ id }) => id === parked)?.attention, null);
		const card = board.lost_deals?.find(({ id }) => id === overlay);
		assert.ok(card);
		const detail = await readNextDealDetail(tx, overlay);
		assert.ok(!("error" in detail));
		const state = {
			phase: card.phase,
			outcome: card.outcome,
			closed_on: card.closed_on,
			invoiced_on: card.invoiced_on,
		};
		assert.partialDeepStrictEqual(detail, state);
		const ontology = await readDocPaths(
			tx,
			"deal",
			overlay,
			"Example imported deal",
			[
				{
					key: "deal_owner",
					relationship: {
						release_key: "example",
						kind: "relationship",
						key: "deal_owner",
						version: 1,
						label: "Deal owner",
						definition: "The partner responsible for a deal.",
					},
					concepts: [],
					read_key: "read",
					source: "deal",
					target: "app_user",
					minimum: 1,
					maximum: 1,
					selector: { field: "owner_user_id" },
				},
			],
		);
		assert.partialDeepStrictEqual(ontology?.facts, state);
	});
});

test("reopening a deal starts a new close period when it closes again", async () => {
	await db.query(`begin; set local engine.user_id = '${joe}'`);
	try {
		const move = async (phase: string, happenedAt: string) => {
			await db.query(
				`insert into deal_phase_change (deal_id, phase, happened_at) values ($1, $2, $3)`,
				[open, phase, happenedAt],
			);
			return (
				await db.query(
					"select closed_on::text from deal_state where deal_id = $1",
					[open],
				)
			).rows[0].closed_on;
		};
		assert.equal(await move("closed", "2026-01-04T04:00Z"), "2026-01-03");
		await db.query(
			`insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on)
				values ($1, 'closed', '2026-01-04T04:00Z', 'won', '2026-01-02')`,
			[open],
		);
		assert.equal(await move("closed", "2026-01-04T12:00Z"), "2026-01-02");
		assert.equal(await move("legal", "2026-01-05T04:00Z"), null);
		assert.equal(await move("closed", "2026-01-06T04:00Z"), "2026-01-05");
		assert.equal(await move("closed", "2026-01-07T04:00Z"), "2026-01-05");
	} finally {
		await db.query("rollback");
	}
});

test("reopening an imported Invoiced deal gives it a new close day", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${open}', 'closed', '2026-04-03T12:00Z'),
			('${open}', 'invoiced', '2026-04-05T12:00Z');
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on)
			values ('${open}', 'invoiced', '2026-04-05T12:00Z', 'won', '2026-04-02');`);
	try {
		const closeDay = async () =>
			(
				await db.query(
					"select closed_on::text from deal_state where deal_id = $1",
					[open],
				)
			).rows[0].closed_on;
		assert.equal(await closeDay(), "2026-04-02");
		await db.query(`set local engine.job = '';
			set local engine.user_id = '${joe}';
			insert into deal_phase_change (deal_id, phase, happened_at)
				values ('${open}', 'legal', '2026-04-07T12:00Z');`);
		assert.equal(await closeDay(), null);
		await db.query(`insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${open}', 'closed', '2026-04-08T04:00Z');`);
		assert.equal(await closeDay(), "2026-04-07");
	} finally {
		await db.query("rollback");
	}
});
