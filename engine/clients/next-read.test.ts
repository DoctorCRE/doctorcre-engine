import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";

const { db, setup, cleanup, request, save, readerUrl } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const brand = randomUUID();
const copied = randomUUID();
const oldClient = randomUUID();
const market = randomUUID();
const filedEmail = randomUUID();
type ClientRow = {
	id: string;
	name: string;
	ref: string;
	owner_label: string;
	owned_by_viewer: boolean;
	active_deals?: { id: string; name: string; other_owner?: string | null }[];
	last_touch?: string | null;
	recorded_client_type: string | null;
	recorded_client_type_label: string | null;
};
type TypeFacet = { slug: string; label: string };
type ClientRecord = ClientRow & {
	party_id: string;
	acquisition_source: string;
	phone: string | null;
	cell: string | null;
	phones?: { number: string; label: string; is_primary: boolean }[];
};
const caller = { user: "joe" };

before(setup);
after(cleanup);

test("Clients opens a location saved through Deals and shows the next owner of a copied client", async (t) => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into phase values ('pending', 'Pending'), ('negotiation', 'Negotiation');
		insert into how_found values ('national_account', 'National account or corporate lead');
		insert into role values ('client', 'Client'), ('national_account', 'National account');
		insert into client_type values ('franchise', 'Franchise');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example First Partner'),
			('${dell}', 'person', 'Example Corrected Owner'),
			('${brand}', 'company', 'Example Brand'),
			('${copied}', 'company', 'Example Copied Client');
		update party set how_found = 'national_account' where id = '${copied}';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_role (party_id, role) values
			('${brand}', 'national_account'), ('${copied}', 'client'), ('${copied}', 'national_account');
		insert into national_account (party_id) values ('${brand}'), ('${copied}');
		insert into client (party_id, owner_user_id) values ('${copied}', '${dell}');
		insert into outside_id (source, value, party_id) values
			('old_system', '${oldClient}', '${copied}'),
			('old_system_ref', 'C-001', '${copied}');
		insert into party_phone (party_id, number, extension, label) values
			('${copied}', '+12025550101', '45', 'work'),
			('${copied}', '+12025550102', null, 'mobile');
		insert into market (id, name) values ('${market}', 'Example Market');
		commit;`);

	const [status, receipt] = await save(caller, "deals", {
		idempotency_key: randomUUID(),
		name: "Example Deal",
		national_account_id: brand,
		market_id: market,
		owner: "joe",
		phase: "pending",
		new_location: { kind: "company", name: "Example New Location" },
	});
	assert.equal(status, 201, JSON.stringify(receipt));

	const invoicedDeal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id, market_id) values
			('${invoicedDeal}', 'Example Invoiced Deal', '${joe}', '${market}');
		insert into deal_party (deal_id, party_id, role) select
			'${invoicedDeal}', party_id, role from deal_party
			where deal_id = '${receipt.deal_id}' and role = 'client';
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${invoicedDeal}', '2026-01-01', 'negotiation');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${invoicedDeal}', '2026-01-02');
		commit;`);

	const get = (path: string) => request(caller, path, { method: "GET" });
	const deal = { id: receipt.deal_id, name: "Example Deal" };
	const list = await get(
		"clients?scope=mine&type=franchise&pipeline=active&sort=last_deal_desc&contract=vendor-directory.v2",
	);
	assert.equal(list.status, 200, await list.clone().text());
	const { rows }: { rows: ClientRow[] } = await list.json();
	assert.equal(rows.length, 1);
	const [location] = rows;
	assert.ok(location);
	assert.equal(location.name, "Example New Location");
	assert.equal(location.ref, location.id);
	assert.equal(location.owned_by_viewer, true);
	assert.deepEqual(location.active_deals, [deal]);
	const added = await get(
		`clients/${location.id}?contract=vendor-directory.v2`,
	);
	assert.equal(added.status, 200);
	const { record: created }: { record: ClientRecord } = await added.json();
	assert.equal(created.ref, location.ref);
	assert.deepEqual(created.active_deals, [deal]);
	assert.equal(created.acquisition_source, "national_account");

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at, summary) values
			('${filedEmail}', 'email', '2026-01-02', 'Email from Example New Location: Re: Fwd: LOI update');
		insert into email (activity_id, sender, subject, body, imported) values
			('${filedEmail}', 'demo@example.test', 'Re: Fwd: LOI update', 'The updated lease is ready.', true);
		insert into activity_about (activity_id, deal_id, party_id) values
			('${filedEmail}', '${deal.id}', null), ('${filedEmail}', null, '${location.id}');
		commit;`);
	const activity = await request(
		caller,
		`recent-activity?query=Example+New+Location&ref=${location.id}`,
		{ method: "GET" },
		{},
	);
	assert.equal(activity.status, 200, await activity.clone().text());
	const recent: { catch_up: { timeline: object[] } } = await activity.json();
	assert.partialDeepStrictEqual(recent.catch_up.timeline[0], {
		deal_id: deal.id,
		email_subject: "Re: Fwd: LOI update",
		email_line: "LOI update from Client",
		summary: "Email from Example New Location: Re: Fwd: LOI update",
		detail: "The updated lease is ready.",
	});

	await t.test(
		"the drawer includes filed notes and keeps the copied summary once",
		async () => {
			const earlier = randomUUID();
			const later = randomUUID();
			const copiedFollowUp = randomUUID();
			const legacyNote = `md5('old_system:client:${oldClient}:notes')::uuid`;
			await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into activity (id, kind, happened_at, summary) values
				('${later}', 'note', '2026-01-04', 'Example later note'),
				('${earlier}', 'note', '2026-01-03', 'Example earlier note'),
				(${legacyNote}, 'note', '2026-01-01', 'Example copied summary'),
				('${copiedFollowUp}', 'note', '2026-01-02', 'Example follow-up');
			insert into activity_about (activity_id, party_id) values
				('${later}', '${location.id}'), ('${earlier}', '${location.id}'),
				('${copiedFollowUp}', '${copied}');
			commit;`);
			const notes = async (id: string) => {
				const response = await get(`clients/${id}`);
				assert.equal(response.status, 200);
				const { record }: { record: { notes: string | null } } =
					await response.json();
				return record.notes;
			};
			assert.equal(
				await notes(location.id),
				"Example earlier note\n\nExample later note",
			);
			const copiedNotes = "Example copied summary\n\nExample follow-up";
			assert.equal(await notes(oldClient), copiedNotes);
			await db.query(`begin; select set_config('engine.job', 'old_system', true);
			insert into activity_about (activity_id, party_id) values (${legacyNote}, '${copied}');
			commit;`);
			assert.equal(await notes(oldClient), copiedNotes);
		},
	);

	await t.test(
		"filed client and deal notes count as touches, and deal owners are opt-in",
		async () => {
			const dealNote = randomUUID();
			await db.query(`begin; select set_config('engine.job', 'old_system', true);
			update deal set owner_user_id = '${dell}' where id = '${deal.id}';
			insert into activity (id, kind, happened_at, summary)
				values ('${dealNote}', 'note', '2026-01-07T02:00:00Z', 'Example note filed on the deal');
			insert into activity_about (activity_id, deal_id) values ('${dealNote}', '${deal.id}');
			commit;`);
			const filter =
				"clients?check_in=1&sort=last_contact&contract=vendor-directory.v2";
			const legacy = await get(filter);
			assert.equal(legacy.status, 200);
			const { rows: oldRows }: { rows: ClientRow[] } = await legacy.json();
			assert.deepEqual(
				oldRows.find(({ id }) => id === location.id)?.active_deals,
				[deal],
			);
			assert.equal(
				oldRows.find(({ id }) => id === copied)?.last_touch,
				"2026-01-01",
			);
			assert.equal(
				oldRows.find(({ id }) => id === location.id)?.last_touch,
				"2026-01-06",
			);
			const optedIn = await get(`${filter}&deal_owners=1`);
			assert.equal(optedIn.status, 200, await optedIn.clone().text());
			const { rows: newRows }: { rows: ClientRow[] } = await optedIn.json();
			const row = newRows.find(({ id }) => id === location.id);
			assert.equal(row?.owner_label, "Example First Partner");
			assert.deepEqual(row?.active_deals, [{ ...deal, other_owner: "dell" }]);
		},
	);

	const copiedList = await get(
		"clients?owner=dell&q=C-001&contract=vendor-directory.v2",
	);
	assert.equal(copiedList.status, 200);
	const { rows: matches }: { rows: ClientRow[] } = await copiedList.json();
	assert.equal(matches.length, 1);
	const [copiedRow] = matches;
	assert.ok(copiedRow);
	assert.equal(copiedRow.owner_label, "Example Corrected Owner");
	assert.equal(copiedRow.ref, "C-001");
	assert.deepEqual(copiedRow.active_deals, []);
	await t.test("drawer echoes the requested old UUID", async () => {
		const requestedId = oldClient.toUpperCase();
		const response = await get(`clients/${requestedId}`);
		assert.equal(response.status, 200, await response.clone().text());
		const { record }: { record: ClientRecord } = await response.json();
		assert.equal(record.id, requestedId);
		assert.equal(record.party_id, copied);
		assert.equal(record.name, "Example Copied Client");
		assert.equal(record.owner_label, "Example Corrected Owner");
		assert.equal(record.owned_by_viewer, false);
		assert.equal(record.ref, "C-001");
	});
	await t.test("next drawer opens copied roster refs", async () => {
		const response = await get("clients/C-001");
		assert.equal(response.status, 200, await response.clone().text());
		const { record }: { record: ClientRecord } = await response.json();
		assert.equal(record.id, copiedRow.id);
		assert.equal(record.ref, "C-001");
	});
	await t.test("national account role sets type and facet", async () => {
		const response = await get("clients?type=national_account");
		assert.equal(response.status, 200, await response.clone().text());
		const {
			rows,
			facets,
		}: {
			rows: ClientRow[];
			facets: { types: TypeFacet[] };
		} = await response.json();
		assert.equal(rows.length, 1);
		assert.partialDeepStrictEqual(rows[0], {
			id: copiedRow.id,
			recorded_client_type: "national_account",
			recorded_client_type_label: "National account",
			is_national_account: true,
			client_tile_group: "national",
		});
		const drawer = await get(`clients/${copiedRow.id}`);
		assert.partialDeepStrictEqual(await drawer.json(), {
			record: { is_national_account: true, client_tile_group: "national" },
		});
		assert.deepEqual(
			facets.types.find(({ slug }) => slug === "national_account"),
			{
				slug: "national_account",
				label: "National account",
			},
		);
	});
	await t.test("drawer includes the stored phone extension", async () => {
		const response = await get(`clients/${copiedRow.id}`);
		assert.equal(response.status, 200, await response.clone().text());
		const { record }: { record: ClientRecord } = await response.json();
		assert.equal(record.phone, "+12025550101 x45");
		assert.equal(record.cell, "+12025550102");
	});
});

test("A client with no practice type groups by its specialty in the list and drawer", async () => {
	const doctor = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into specialty values ('example_chiro', 'Chiropractic');
		insert into party (id, kind, name, how_found) values
			('${doctor}', 'person', 'Example Specialty Doctor', 'national_account');
		insert into party_role (party_id, role) values ('${doctor}', 'client');
		insert into party_specialty (person_id, specialty) values ('${doctor}', 'example_chiro');
		insert into client (party_id, owner_user_id) values ('${doctor}', '${joe}');
		commit;`);
	const grouped = {
		is_national_account: false,
		client_tile_group: "chiropractic",
	};
	const list = await request(caller, "clients?q=Example+Specialty+Doctor", {
		method: "GET",
	});
	assert.equal(list.status, 200, await list.clone().text());
	const { rows }: { rows: object[] } = await list.json();
	assert.equal(rows.length, 1);
	assert.partialDeepStrictEqual(rows[0], grouped);
	assert.equal("specialty" in (rows[0] ?? {}), false);
	const drawer = await request(caller, `clients/${doctor}`, { method: "GET" });
	assert.partialDeepStrictEqual(await drawer.json(), { record: grouped });
});

test("Client detail reports also_vendor only when cross_roles=true and adds no round trips", async (t) => {
	const dual = randomUUID();
	const dualOld = randomUUID();
	const clientOnly = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${dual}', 'company', 'Example Dual Role Practice', 'national_account'),
			('${clientOnly}', 'company', 'Example Client Only Practice', 'national_account');
		insert into party_role (party_id, role) values
			('${dual}', 'client'),
			('${dual}', 'vendor'),
			('${clientOnly}', 'client');
		insert into client (party_id, owner_user_id) values
			('${dual}', '${joe}'),
			('${clientOnly}', '${joe}');
		insert into outside_id (source, value, party_id) values
			('old_system', '${dualOld}', '${dual}'),
			('old_system_ref', 'C-901', '${dual}');
		commit;`);

	const get = (path: string) => request(caller, path, { method: "GET" });

	const { result: legacy, calls: legacyCalls } = await countDriverCalls(
		t,
		readerUrl,
		() => get(`clients/${dual}?contract=vendor-directory.v2`),
	);
	assert.equal(legacy.status, 200, await legacy.clone().text());
	const legacyBody = (await legacy.json()) as {
		record: Record<string, unknown>;
	};
	assert.equal("also_vendor" in legacyBody.record, false);

	const { result: withCross, calls: crossCalls } = await countDriverCalls(
		t,
		readerUrl,
		() => get(`clients/${dual}?contract=vendor-directory.v2&cross_roles=true`),
	);
	assert.equal(withCross.status, 200, await withCross.clone().text());
	assert.equal(crossCalls, legacyCalls);
	const crossBody = (await withCross.json()) as {
		record: { party_id: string; also_vendor?: boolean };
	};
	assert.equal(crossBody.record.party_id, dual);
	assert.equal(crossBody.record.also_vendor, true);

	for (const ref of [dualOld, "C-901"]) {
		const res = await get(
			`clients/${ref}?contract=vendor-directory.v2&cross_roles=true`,
		);
		assert.equal(res.status, 200, `${ref}: ${await res.clone().text()}`);
		const body = (await res.json()) as {
			record: { party_id: string; also_vendor?: boolean };
		};
		assert.equal(body.record.party_id, dual);
		assert.equal(body.record.also_vendor, true, ref);
	}

	const solo = await get(
		`clients/${clientOnly}?contract=vendor-directory.v2&cross_roles=true`,
	);
	assert.equal(solo.status, 200, await solo.clone().text());
	const soloBody = (await solo.json()) as { record: { also_vendor?: boolean } };
	assert.equal(soloBody.record.also_vendor, false);

	await t.test("rejects unsupported cross_roles values", async () => {
		const bad = await get(
			`clients/${dual}?contract=vendor-directory.v2&cross_roles=false`,
		);
		assert.equal(bad.status, 400);
	});
});

test("Client detail gates phones on vendor-directory.v3 and returns all stored work, mobile, and home phones in primary-first order", async () => {
	const multiPhone = randomUUID();
	const noPhones = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found values ('national_account', 'National account or corporate lead') on conflict do nothing;
		insert into role values ('client', 'Client') on conflict do nothing;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example First Partner') on conflict do nothing;
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true) on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${multiPhone}', 'company', 'Example Multi-Phone Clinic', 'national_account'),
			('${noPhones}', 'company', 'Example Phone-Free Clinic', 'national_account');
		insert into party_role (party_id, role) values
			('${multiPhone}', 'client'),
			('${noPhones}', 'client');
		insert into client (party_id, owner_user_id) values
			('${multiPhone}', '${joe}'),
			('${noPhones}', '${joe}');
		insert into party_phone (party_id, number, extension, label, is_primary, created_at) values
			('${multiPhone}', '+12025550152', null, 'work', false, '2026-01-01T10:00:00Z'),
			('${multiPhone}', '+12025550151', '201', 'work', true, '2026-01-02T10:00:00Z'),
			('${multiPhone}', '+12025550153', null, 'mobile', false, '2026-01-03T10:00:00Z'),
			('${multiPhone}', '+12025550154', null, 'home', false, '2026-01-04T10:00:00Z');
		commit;`);

	for (const query of [
		"",
		"?contract=vendor-directory.v1",
		"?contract=vendor-directory.v2",
	]) {
		for (const clientId of [multiPhone, noPhones]) {
			const res = await request(caller, `clients/${clientId}${query}`, {
				method: "GET",
			});
			assert.equal(res.status, 200, `${clientId}${query}`);
			const { record }: { record: ClientRecord } = await res.json();
			assert.equal("phones" in record, false, `${clientId}${query}`);
			if (query === "?contract=vendor-directory.v2") {
				assert.deepEqual(record.active_deals, []);
			}
		}
	}

	const response = await request(
		caller,
		`clients/${multiPhone}?contract=vendor-directory.v3`,
		{ method: "GET" },
	);
	assert.equal(response.status, 200, await response.clone().text());
	const { record }: { record: ClientRecord } = await response.json();
	assert.equal(record.phone, "+12025550151 x201");
	assert.equal(record.cell, "+12025550153");
	assert.deepEqual(record.active_deals, []);
	assert.deepEqual(record.phones, [
		{ number: "+12025550151 x201", label: "work", is_primary: true },
		{ number: "+12025550152", label: "work", is_primary: false },
		{ number: "+12025550153", label: "mobile", is_primary: false },
		{ number: "+12025550154", label: "home", is_primary: false },
	]);

	const emptyResponse = await request(
		caller,
		`clients/${noPhones}?contract=vendor-directory.v3`,
		{ method: "GET" },
	);
	assert.equal(emptyResponse.status, 200, await emptyResponse.clone().text());
	const { record: emptyRecord }: { record: ClientRecord } =
		await emptyResponse.json();
	assert.deepEqual(emptyRecord.active_deals, []);
	assert.deepEqual(emptyRecord.phones, []);
});
