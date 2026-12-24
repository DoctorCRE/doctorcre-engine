import assert from "node:assert/strict";
import { test } from "node:test";
import { centralEvening, freezeAtCentralEvening } from "./test-clock.ts";
import { copyTest } from "./test-copy.ts";
import worker from "./test-worker.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const agent = id(1);

// Parties 12 and 13 are deleted and merged, clients 22 to 24 are merged or
// sit on them, so their closed deals stay off the tracker.
const SEED = `
insert into actor (id, slug, kind, display_name)
	values ('${agent}', 'invoices-agent', 'human', 'Example');
insert into contact_state (slug, label, contactable, sort) values ('active', 'Example', true, 1);
insert into deal_type_ref (slug, label, sort) values ('invoices-lease', 'Example', 1);
insert into deal_lane (slug, label, sort) values ('territory', 'Example', 1);
insert into deal_phase (slug, label) values ('closed', 'Example'), ('invoices-open', 'Example');
insert into party (id, kind, name, deleted_at, created_by, updated_by) values
	('${id(11)}', 'org', 'Example Clinic', null, '${agent}', '${agent}'),
	('${id(12)}', 'org', 'Example Gone', now(), '${agent}', '${agent}');
insert into party (id, kind, name, merged_into, created_by, updated_by)
	values ('${id(13)}', 'org', 'Example Twin Clinic', '${id(11)}', '${agent}', '${agent}');
insert into client (id, party_id, merged_into, created_by, updated_by) values
	('${id(21)}', '${id(11)}', null, '${agent}', '${agent}'),
	('${id(22)}', '${id(11)}', '${id(21)}', '${agent}', '${agent}'),
	('${id(23)}', '${id(12)}', null, '${agent}', '${agent}'),
	('${id(24)}', '${id(13)}', null, '${agent}', '${agent}');
insert into deal (id, client_id, name, phase, outcome, closed_on, invoiced_on, owner, lane,
	deal_type, created_by, updated_by)
select v.*, 'invoices-lease', '${agent}'::uuid, '${agent}'::uuid from (values
	('${id(31)}'::uuid, '${id(21)}'::uuid, 'Example Alpha', 'closed', null::text, '2026-08-01'::date, null::date, 'invoices-agent', 'territory'),
	('${id(32)}', '${id(21)}', 'Example Beta', 'closed', 'won', '2026-07-15', '2026-07-20', null, null),
	('${id(33)}', '${id(21)}', 'Example Gamma', 'invoices-open', null, null, '2026-09-30', null, null),
	('${id(34)}', '${id(21)}', 'Example Delta', 'invoices-open', null, null, null, null, null),
	('${id(35)}', '${id(21)}', 'Example Lost', 'closed', 'lost', null, null, null, null),
	('${id(36)}', '${id(21)}', 'Example Paused', 'closed', 'paused', null, null, null, null),
	('${id(37)}', '${id(21)}', 'Example Open', 'invoices-open', null, null, null, null, null),
	('${id(38)}', '${id(22)}', 'Example Merged Client', 'closed', null, null, null, null, null),
	('${id(39)}', '${id(23)}', 'Example Deleted Party', 'closed', null, null, null, null, null),
	('${id(40)}', '${id(24)}', 'Example Merged Party', 'closed', null, null, null, null, null),
	('${id(52)}', '${id(21)}', 'Example Twin', 'closed', null, null, null, null, null),
	('${id(53)}', '${id(21)}', 'Example Twin', 'closed', null, null, null, null, null)
) v;
insert into commission (id, deal_id, gross_amount, status, invoiced_on, received_on, due_on,
	version, created_by)
select v.*, '${agent}'::uuid from (values
	('${id(43)}'::uuid, '${id(32)}'::uuid, 10::numeric, 'expected', null::date, null::date, null::date, 1),
	('${id(44)}', '${id(32)}', 0, 'expected', null, null, null, 1),
	('${id(41)}', '${id(32)}', 999.5, 'invoiced', '2026-09-02', null, null, 3),
	('${id(42)}', '${id(32)}', 1250, 'received', '2026-07-20', '2026-08-10', '2026-08-19', 1),
	('${id(46)}', '${id(34)}', 75, 'expected', null, null, null, 1),
	('${id(45)}', '${id(34)}', 500, 'invoiced', '2026-10-01', null, '2026-10-31', 1)
) v;
`;

const get = (url: string, slug: string) =>
	worker.request(
		"https://app.example.test/api/engine/invoices",
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug, display: "Example Partner" },
						csrf_token: "made-up-csrf",
					}),
			},
			DATABASE: { connectionString: url },
		},
	);

test("the tracker shows invoiced, paid and awaiting deals as of the Central day", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	try {
		await setup();
		await db.query(`begin;
			set local search_path = public;
			${SEED}
			delete from commission where id in ('${id(43)}', '${id(44)}');
			insert into deal_lane (slug, label, sort) values ('national', 'Example', 2);
			update deal set phase = 'closed', lane = 'national' where id = '${id(34)}';
			insert into commission (id, deal_id, gross_amount, status, invoiced_on, received_on,
				version, created_by) values
				('${id(47)}', '${id(31)}', 800, 'expected', null, null, 1, '${agent}'),
				('${id(48)}', '${id(32)}', 100, 'received', '2026-07-25', '2026-08-15', 1, '${agent}');
			commit;`);
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values
				('${agent}', 'person', 'Example Partner'), ('${id(2)}', 'person', 'Example Other Partner'),
				('${id(11)}', 'company', 'Example Clinic'), ('${id(15)}', 'company', 'Example National Brand'),
				('${id(16)}', 'company', 'Example National Location');
			insert into app_user (id, slug) values ('${agent}', 'invoices-agent'), ('${id(2)}', 'other-partner');
			insert into role (slug, label) values ('client', 'Client'), ('national_account', 'National account');
			insert into how_found (slug, label) values ('referral', 'Referral');
			update party set how_found = 'referral' where id in ('${id(11)}', '${id(16)}');
			insert into party_role (party_id, role) values
				('${id(11)}', 'client'), ('${id(16)}', 'client'), ('${id(15)}', 'national_account');
			insert into client (party_id) values ('${id(16)}');
			insert into national_account (party_id) values ('${id(15)}');
			insert into client_brand (location_id, brand_id, started_on)
				values ('${id(16)}', '${id(15)}', '2026-01-01');
			insert into phase (slug, label) values ('closed', 'Closed'), ('invoices-open', 'Open');
			insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
				values ('${agent}', 1, '${id(2)}', 0.8);
			insert into deal (id, name, owner_user_id)
				select id, name, '${agent}' from public.deal where id in
				('${id(31)}', '${id(32)}', '${id(33)}', '${id(34)}', '${id(52)}', '${id(53)}');
			insert into deal_party (deal_id, party_id, role)
				select id, case when id = '${id(34)}' then '${id(16)}'::uuid else '${id(11)}' end, 'client'
				from deal;
			insert into deal_phase_change (deal_id, phase, happened_at)
				select d.id, o.phase, '2026-07-15T18:00:00Z' from deal d join public.deal o using (id);
			insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${id(33)}', '2026-09-30');
			insert into commission (deal_id, gross, expected) values ('${id(31)}', 800, null), ('${id(32)}', 2349.50, null),
				('${id(34)}', 575, null), ('${id(33)}', 1500, 900), ('${id(52)}', null, 640);
			insert into commission_payment (id, deal_id, amount, invoiced_on, received_on, due_on)
				select id, deal_id, gross_amount, invoiced_on, received_on, due_on from public.commission;
			delete from deal_invoice where payment_id = '${id(48)}';
			commit;`);
		await freezeAtCentralEvening(db);

		const response = await get(connectionString, "invoices-agent");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const data = await response.json();
		assert.partialDeepStrictEqual(data, {
			schema_version: "invoice-tracker.v1",
			actor: "invoices-agent",
		});
		assert.ok(
			data &&
				typeof data === "object" &&
				"entries" in data &&
				Array.isArray(data.entries),
		);
		for (const row of data.entries) {
			assert.equal(row.as_of, centralEvening.day);
			if (row.commission_id !== null) {
				assert.ok(
					Number.isSafeInteger(row.base_version) && row.base_version > 0,
				);
			}
		}
		const entries: ReturnType<typeof visibleEntry>[] =
			data.entries.map(visibleEntry);
		entries.sort((a, b) => a.key.localeCompare(b.key));
		const expected = [
			{
				deal: id(32),
				key: id(41),
				state: "invoiced",
				amount: "999.50",
				invoiceDay: "2026-09-02",
				paidDay: null,
				dueDay: null,
			},
			{
				deal: id(32),
				key: id(42),
				state: "received",
				amount: "1250.00",
				invoiceDay: "2026-07-20",
				paidDay: "2026-08-10",
				dueDay: "2026-08-19",
			},
			{
				deal: id(32),
				key: id(48),
				state: "received",
				amount: "100.00",
				// The next read dates installments by their invoice occurrence, and this paid one has none.
				invoiceDay: null,
				paidDay: "2026-08-15",
				dueDay: null,
			},
			{
				deal: id(34),
				key: id(45),
				state: "invoiced",
				amount: "500.00",
				invoiceDay: "2026-10-01",
				paidDay: null,
				dueDay: "2026-10-31",
				national: true,
			},
			{
				deal: id(34),
				key: id(46),
				state: "expected",
				amount: "75.00",
				dealCommission: "575.00",
				invoiceDay: null,
				paidDay: null,
				dueDay: null,
				national: true,
			},
			{
				deal: id(31),
				key: id(47),
				state: "expected",
				amount: "800.00",
				dealCommission: "800.00",
				invoiceDay: null,
				paidDay: null,
				dueDay: null,
			},
			{
				deal: id(33),
				key: `awaiting:${id(33)}`,
				state: null,
				amount: null,
				suggested: "1500.00",
				dealCommission: "1500.00",
				invoiceDay: "2026-09-30",
				paidDay: null,
				dueDay: null,
			},
			{
				deal: id(52),
				key: `awaiting:${id(52)}`,
				state: null,
				amount: null,
				suggested: "640.00",
				invoiceDay: null,
				paidDay: null,
				dueDay: null,
			},
			{
				deal: id(53),
				key: `awaiting:${id(53)}`,
				state: null,
				amount: null,
				invoiceDay: null,
				paidDay: null,
				dueDay: null,
			},
		].map((row) => ({
			national: false,
			suggested: null,
			dealCommission: null,
			client: row.national ? "Example National Location" : "Example Clinic",
			...row,
		}));
		const paymentCases = new Map([
			[id(31), "a closed deal with one undated payment"],
			[id(34), "a deal with dated and undated payments"],
		]);
		for (const [dealId, name] of paymentCases) {
			await t.test(`the tracker includes ${name}`, () => {
				assert.deepEqual(
					entries.filter((row) => row.deal === dealId),
					expected.filter((row) => row.deal === dealId),
				);
			});
		}
		const otherDeal = (row: { deal: string }) => !paymentCases.has(row.deal);
		assert.deepEqual(entries.filter(otherDeal), expected.filter(otherDeal));
	} finally {
		await db.query("rollback");
		await cleanup();
	}
});

function visibleEntry(row: {
	deal_id: string;
	commission_id: string | null;
	gross_amount: string | null;
	status: string | null;
	invoiced_on: string | null;
	commission_invoiced_on: string | null;
	received_on: string | null;
	due_on: string | null;
	is_national_account: boolean;
	client_name: string | null;
	suggested_amount: string | null;
	deal_commission?: string | null;
}) {
	return {
		deal: row.deal_id,
		key: row.commission_id ?? `awaiting:${row.deal_id}`,
		state: row.status,
		amount: row.gross_amount,
		suggested: row.suggested_amount,
		dealCommission: row.deal_commission,
		invoiceDay: row.commission_id
			? row.commission_invoiced_on
			: row.invoiced_on,
		paidDay: row.received_on,
		dueDay: row.due_on,
		national: row.is_national_account,
		client: row.client_name,
	};
}
