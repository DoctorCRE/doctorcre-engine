import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const reader = { HOME_INBOX_READ_SCHEMA: "next" };
const joe = { user: "joe" };
const dell = { user: "dell" };

const openStep = id(21);
const preCloseStep = id(22);
const importedPreCloseStep = id(23);
const postCloseStep = id(24);
const preDeathStep = id(25);
const parkedStep = id(26);
const reopenedStep = id(27);
const preCloseInvoicedStep = id(28);
const postCloseInvoicedStep = id(29);
const preInvoiceImportedStep = id(30);
const postInvoiceImportedStep = id(31);
const preLossImportedStep = id(32);
const undatedLossStep = id(33);
const lateImportedInvoiceStep = id(34);
const steps = {
	"an open deal": [openStep, true],
	"a step opened before its deal closed": [preCloseStep, false],
	"a step imported after closing but due before it": [
		importedPreCloseStep,
		false,
	],
	"a step opened after its deal closed": [postCloseStep, true],
	"a step opened before its deal died": [preDeathStep, false],
	"a step on a parked deal": [parkedStep, false],
	"a step on a deal reopened after closing": [reopenedStep, true],
	"a step opened before its deal closed and was invoiced": [
		preCloseInvoicedStep,
		false,
	],
	"a step opened between closing and invoicing": [postCloseInvoicedStep, true],
	"a step opened before an imported invoice": [preInvoiceImportedStep, false],
	"a step opened after an imported invoice": [postInvoiceImportedStep, true],
	"a step opened before an imported loss": [preLossImportedStep, false],
	"a step on an imported loss with no date": [undatedLossStep, false],
	"a step imported after an invoice but due before it": [
		lateImportedInvoiceStep,
		false,
	],
} as const;

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead'), ('invoiced', 'Invoiced'), ('lease', 'Lease');
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner One'), ('${id(2)}', 'person', 'Example Partner Two');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${id(11)}', 'Example Open Deal', '${id(1)}'), ('${id(12)}', 'Example Closed Deal', '${id(1)}'),
			('${id(13)}', 'Example Dead Deal', '${id(1)}'), ('${id(14)}', 'Example Parked Deal', '${id(1)}'),
			('${id(15)}', 'Example Reopened Deal', '${id(1)}'), ('${id(16)}', 'Example Imported Deal', '${id(1)}'),
			('${id(17)}', 'Example Commission Deal', '${id(1)}'), ('${id(18)}', 'Example Invoiced Deal', '${id(1)}'),
			('${id(19)}', 'Example Imported Invoice Deal', '${id(1)}'), ('${id(20)}', 'Example Imported Loss Deal', '${id(1)}'),
			('${id(40)}', 'Example Invoiced Commission Deal', '${id(1)}'), ('${id(41)}', 'Example Imported Commission Deal', '${id(1)}'),
			('${id(42)}', 'Example Undated Loss Deal', '${id(1)}'), ('${id(43)}', 'Example Late Invoice Deal', '${id(1)}');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${id(12)}', now() - interval '30 days', 'closed', null),
			('${id(16)}', now() - interval '30 days', 'closed', null),
			('${id(17)}', now() - interval '30 days', 'closed', null),
			('${id(13)}', now() - interval '30 days', 'dead', 'Client withdrew'),
			('${id(15)}', now() - interval '40 days', 'closed', null),
			('${id(15)}', now() - interval '35 days', 'lease', null),
			('${id(18)}', now() - interval '30 days', 'closed', null),
			('${id(18)}', now() - interval '5 days', 'invoiced', null),
			('${id(40)}', now() - interval '30 days', 'closed', null),
			('${id(40)}', now() - interval '5 days', 'invoiced', null);
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${id(19)}', (now() at time zone 'America/Chicago')::date - 20),
			('${id(41)}', (now() at time zone 'America/Chicago')::date - 20),
			('${id(43)}', (now() at time zone 'America/Chicago')::date - 20);
		insert into imported_deal_board (deal_id, phase, outcome, closed_on) values
			('${id(20)}', 'dead', 'lost', (now() at time zone 'America/Chicago')::date - 20),
			('${id(42)}', 'dead', 'lost', null);
		insert into next_step (id, deal_id, owner_party_id, what, created_at, due_on)
		select v.id, v.deal_id, '${id(1)}', v.what, now() - v.created_ago * interval '1 day',
			(now() at time zone 'America/Chicago')::date - v.due_ago
		from (values
			('${openStep}'::uuid, '${id(11)}'::uuid, 'Send the open lease', 50, 2),
			('${preCloseStep}', '${id(12)}', 'Send the closing packet', 50, 40),
			('${importedPreCloseStep}', '${id(16)}', 'Confirm the closing date', 10, 32),
			('${postCloseStep}', '${id(17)}', 'Follow up on the commission check', 10, 2),
			('${preDeathStep}', '${id(13)}', 'Send the revised offer', 50, 2),
			('${parkedStep}', '${id(14)}', 'Check in on the paused search', 50, 2),
			('${reopenedStep}', '${id(15)}', 'Tour the second suite', 50, 2),
			('${preCloseInvoicedStep}', '${id(18)}', 'Sign the closing statement', 50, 2),
			('${postCloseInvoicedStep}', '${id(40)}', 'Send the commission invoice', 10, 2),
			('${preInvoiceImportedStep}', '${id(19)}', 'Confirm the rent start', 50, 2),
			('${postInvoiceImportedStep}', '${id(41)}', 'Chase the commission payment', 10, 2),
			('${preLossImportedStep}', '${id(20)}', 'Send the counter offer', 50, 2),
			('${undatedLossStep}', '${id(42)}', 'Return the signed proposal', 1, 2),
			('${lateImportedInvoiceStep}', '${id(43)}', 'Record the rent start', 1, 25)
		) v(id, deal_id, what, created_ago, due_ago);
		select set_config('engine.job', '', true), set_config('engine.user_id', '${id(1)}', true);
		update deal set parking_reason = 'client_paused' where id = '${id(14)}';
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function read(caller: { user: string }, path: string) {
	const response = await request(caller, path, { method: "GET" }, reader);
	assert.equal(response.status, 200);
	return response.text();
}

const surfaces = {
	"the Home inbox": () => read(joe, "home/inbox"),
	"the Home dashboard": () =>
		read(joe, "home/inbox?view=dashboard&contract=home-inbox.v6"),
	"covered Home": () =>
		read(dell, "home/inbox?view=dashboard&contract=home-inbox.v6&cover=other"),
	"Today's reminders": () => read(joe, "home/today"),
};

for (const [surface, readSurface] of Object.entries(surfaces)) {
	test(`${surface} admits only steps that are still live work`, async () => {
		const text = await readSurface();
		const shown = Object.fromEntries(
			Object.entries(steps).map(([scenario, [step]]) => [
				scenario,
				text.includes(step),
			]),
		);
		const expected = Object.fromEntries(
			Object.entries(steps).map(([scenario, [, kept]]) => [scenario, kept]),
		);
		assert.deepEqual(shown, expected);
	});
}

test("the Deal Page keeps unfinished steps on ended and parked deals", async () => {
	for (const [deal, step] of [
		[id(12), preCloseStep],
		[id(13), preDeathStep],
		[id(14), parkedStep],
	] as const) {
		const response = await request(
			joe,
			`deals/${deal}`,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200);
		assert.ok((await response.text()).includes(step), step);
	}
});
