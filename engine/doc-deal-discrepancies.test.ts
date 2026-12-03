import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	claim,
	cleanup,
	db,
	issue,
	owner,
	send,
	setup,
	tool,
} from "./test-doc-mcp.ts";

const rent = "Discrepancy: quoted rent differs";
const suite = "Discrepancy: suite area differs";
const namedSettlement = "Settled: quoted rent confirmed at $32/sf";
const reopenedRent = "Discrepancy: quoted rent differs again";
const tour = "Tour moved to Friday";

type Note = { summary: string; happened_at: string };
type Deal = { id: string; name: string };

let credential: string;
before(async () => {
	await setup();
	await db.query("set engine.job = 'old_system'");
	({ credential } = await issue(owner));
});
after(cleanup);

async function newDeal(name = "Deal A"): Promise<Deal> {
	const id = randomUUID();
	const deal = { id, name: `${name} ${id}` };
	await db.query(
		`with added as (
			insert into deal (id, name, owner_user_id) values ($1, $2, $3) returning id
		)
		insert into deal_phase_change (deal_id, happened_at, phase)
		select id, '2026-01-01T00:00:00Z', 'pending' from added`,
		[id, deal.name, owner],
	);
	return deal;
}

function note(time: string, summary: string): Note {
	return { summary, happened_at: `2026-01-09T${time}:00.000Z` };
}

async function addNote(deal: Deal, entry: Note, id = randomUUID()) {
	await db.query(
		`with added as (
			insert into activity (id, kind, happened_at, summary)
			values ($4, 'note', $2, $3) returning id
		)
		insert into activity_about (activity_id, deal_id) select id, $1 from added`,
		[deal.id, entry.happened_at, entry.summary, id],
	);
}

async function readDeal(deal: Deal): Promise<{
	activity: Note[];
	open_discrepancies?: Note[];
}> {
	const request = send(credential, await claim(owner));
	const matches = await tool(request, "find", { kind: "deal", query: deal.id });
	assert.equal(matches.length, 1);
	assert.deepEqual(matches[0].ref, { kind: "deal", id: deal.id });
	const source = `deal:${deal.id}`;
	assert.equal(matches[0].source, source);
	const facts = await tool(request, "read", { source });
	assert.equal(facts?.name, deal.name);
	return facts;
}

function datedActivity(activity: Note[]) {
	return activity.map(({ summary, happened_at }) => ({
		summary,
		happened_at: new Date(happened_at).toISOString(),
	}));
}

function assertOpen(
	facts: { open_discrepancies?: Note[] },
	...expected: string[]
) {
	assert.deepEqual(
		facts.open_discrepancies?.map(({ summary }) => summary),
		expected,
		"open discrepancies in the exact-deal MCP response",
	);
}

test("Doc identifies the rent discrepancy while keeping a tour note as ordinary activity", async () => {
	const deal = await newDeal();
	const discrepancy = note("09:00", rent);
	const tourUpdate = note("09:30", tour);
	await addNote(deal, discrepancy);
	const beforeTour = await readDeal(deal);
	await addNote(deal, tourUpdate);
	const afterTour = await readDeal(deal);

	assert.deepEqual(datedActivity(afterTour.activity), [
		tourUpdate,
		discrepancy,
	]);
	assertOpen(beforeTour, rent);
	assertOpen(afterTour, rent);
});

test("Doc closes a discrepancy by recorded time and keeps both original activity notes", async () => {
	const deal = await newDeal();
	const discrepancy = note("09:00", rent);
	const settlement = note("11:00", "Settled");
	await addNote(deal, settlement);
	await addNote(deal, discrepancy);

	const facts = await readDeal(deal);
	assert.deepEqual(datedActivity(facts.activity), [settlement, discrepancy]);
	assertOpen(facts);
});

for (const settlement of ["Settled", "Settled — confirmed with landlord"]) {
	test(`Doc uses "${settlement}" to close the latest earlier open discrepancy only`, async () => {
		const deal = await newDeal();
		await addNote(deal, note("09:00", rent));
		await addNote(deal, note("10:00", suite));
		await addNote(deal, note("11:00", settlement));
		const afterFirst = await readDeal(deal);
		await addNote(deal, note("12:00", "Settled"));
		const afterSecond = await readDeal(deal);

		assertOpen(afterFirst, rent);
		assertOpen(afterSecond);
	});
}

test("Doc's named rent settlement leaves the newer suite-area discrepancy open", async () => {
	const deal = await newDeal();
	await addNote(deal, note("09:00", rent));
	await addNote(deal, note("10:00", suite));
	await addNote(deal, note("11:00", namedSettlement));

	assertOpen(await readDeal(deal), suite);
});

test("Doc leaves the suite-area discrepancy open when a named rent settlement has no match", async () => {
	const deal = await newDeal();
	await addNote(deal, note("10:00", suite));
	await addNote(deal, note("11:00", namedSettlement));

	assertOpen(await readDeal(deal), suite);
});

test("Doc leaves the rent discrepancy open after a settlement dated 08:59", async () => {
	const deal = await newDeal();
	await addNote(deal, note("09:00", rent));
	await addNote(deal, note("08:59", "Settled"));

	assertOpen(await readDeal(deal), rent);
});

test("Doc leaves the rent discrepancy open when both notes are dated 09:00", async () => {
	const deal = await newDeal();
	await addNote(
		deal,
		note("09:00", rent),
		"00000000-0000-4000-8000-000000000001",
	);
	await addNote(
		deal,
		note("09:00", "Settled"),
		"00000000-0000-4000-8000-000000000002",
	);

	assertOpen(await readDeal(deal), rent);
});

test("Doc leaves Deal A's rent discrepancy open after a settlement on Deal B", async () => {
	const deal = await newDeal();
	const otherDeal = await newDeal("Deal B");
	await addNote(deal, note("09:00", rent));
	await addNote(otherDeal, note("11:00", "Settled"));

	assertOpen(await readDeal(deal), rent);
});

test("Doc reports only the reopened rent discrepancy while keeping the original activity", async () => {
	const deal = await newDeal();
	const discrepancy = note("09:00", rent);
	const settlement = note("11:00", "Settled");
	const reopened = note("12:00", reopenedRent);
	await addNote(deal, discrepancy);
	await addNote(deal, settlement);
	const beforeReopening = await readDeal(deal);
	await addNote(deal, reopened);
	const afterReopening = await readDeal(deal);

	assert.deepEqual(datedActivity(afterReopening.activity), [
		reopened,
		settlement,
		discrepancy,
	]);
	assertOpen(beforeReopening);
	assertOpen(afterReopening, reopenedRent);
});
