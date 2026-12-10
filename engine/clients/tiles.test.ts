import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { clientTileGroupOf } from "../../shared/directory.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const brand = randomUUID();
const parkedAfterClosing = randomUUID();
const secondDentalDeal = randomUUID();
const open = randomUUID();
const past = randomUUID();
const roster = randomUUID();
const dental = randomUUID();
const vet = randomUUID();
const unset = randomUUID();
const other = randomUUID();
const nonHealthcare = randomUUID();
type Mix = {
	total: number;
	open_deal: number;
	past_client: number;
	no_deal_yet: number;
};
type Tiles = {
	all: Mix;
	national_accounts: Mix & { accounts: number };
	practice_types: (Mix & { practice_type: string })[];
	not_set: Mix;
};
const mix = (total: number, open_deal = 0, past_client = 0): Mix => ({
	total,
	open_deal,
	past_client,
	no_deal_yet: total - open_deal - past_client,
});

before(async () => {
	await setup();
	const clients = [
		open,
		past,
		roster,
		dental,
		vet,
		unset,
		other,
		nonHealthcare,
	];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into practice_type values ('example_finance', 'Example finance', false);
		insert into phase values ('negotiation', 'Negotiation'), ('closed', 'Closed'), ('dead', 'Dead'),
			('unplaced', 'Example unplaced');
		insert into role values ('client', 'Client'), ('national_account', 'National account');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner One'),
			('${dell}', 'person', 'Example Partner Two'),
			('${brand}', 'company', 'Example Brand'),
			${clients.map((id, i) => `('${id}', 'company', 'Example Client ${i}')`).join(", ")};
		update party set how_found = 'referral' where name like 'Example Client %';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_role (party_id, role) values ('${brand}', 'national_account'),
			${clients.map((id) => `('${id}', 'client')`).join(", ")};
		insert into national_account (party_id) values ('${brand}');
		insert into client (party_id, owner_user_id) values
			${clients.map((id) => `('${id}', '${id === vet ? dell : joe}')`).join(", ")};
		insert into client_vertical (party_id, vertical) values
			('${open}', 'Dental'), ('${past}', 'Dental'), ('${roster}', 'Dental'),
			('${dental}', 'Dental'), ('${vet}', 'Veterinary'), ('${other}', 'Other'),
			('${nonHealthcare}', 'Example finance');
		insert into client_brand (location_id, brand_id, started_on) values
			('${open}', '${brand}', '2020-01-01'), ('${vet}', '${brand}', '2020-01-01');
		insert into deal (id, name, owner_user_id) values
			('${open}', 'Example National Deal', '${joe}'), ('${past}', 'Example Closed Deal', '${joe}'),
			('${roster}', 'Example Dead Deal', '${joe}'), ('${dental}', 'Example Open Deal', '${joe}'),
			('${secondDentalDeal}', 'Example Second Open Deal', '${joe}'),
			('${other}', 'Example Unplaced Local Deal', '${joe}');
		set local engine.user_id = '${joe}';
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${vet}', 'Example Parked National Deal', '${dell}', 'client_paused'),
			('${unset}', 'Example Parked Local Deal', '${joe}', 'client_paused'),
			('${parkedAfterClosing}', 'Example Parked Later Deal', '${joe}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) values
			('${open}', '${open}', 'client'), ('${past}', '${past}', 'client'), ('${roster}', '${roster}', 'client'),
			('${dental}', '${dental}', 'client'), ('${other}', '${other}', 'client'),
			('${secondDentalDeal}', '${dental}', 'client'),
			('${vet}', '${vet}', 'client'), ('${unset}', '${unset}', 'client'), ('${parkedAfterClosing}', '${past}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${open}', '2026-01-01', 'unplaced'), ('${other}', '2026-01-01', 'unplaced'),
			('${past}', '2026-01-01', 'closed'), ('${dental}', '2026-01-01', 'negotiation'),
			('${secondDentalDeal}', '2026-01-02', 'negotiation'),
			('${vet}', '2026-01-01', 'negotiation'), ('${unset}', '2026-01-01', 'negotiation'),
			('${parkedAfterClosing}', '2026-01-02', 'negotiation');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${roster}', '2026-01-01', 'dead', 'Example reason');
		update party set city = 'Example Bay' where id = '${dental}';
		update party set city = 'Example Acres' where id = '${past}';
		commit;`);
});
after(cleanup);

const read = async (query: string) => {
	const response = await request(
		{ user: "joe" },
		`clients?${query}`,
		{ method: "GET" },
		{ DIRECTORY_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()) as {
		total: number;
		rows: {
			id: string;
			recorded_status: string;
			active_deals?: { id: string; name: string }[];
			is_national_account: boolean;
			client_tile_group: string | null;
		}[];
		tiles: Tiles;
	};
};

test("Clients counts a tile per practice type, most clients first, with Not set apart", async () => {
	const { tiles } = await read("tiles=true");
	assert.deepEqual(tiles, {
		all: mix(8, 2, 1),
		national_accounts: { accounts: 1, ...mix(2, 1) },
		practice_types: [
			{ practice_type: "Dental", ...mix(4, 2, 1) },
			{ practice_type: "Veterinary", ...mix(1) },
			{ practice_type: "Other", ...mix(2) },
		],
		not_set: mix(1),
	});
});

test("The practice type choices include healthcare flags and types with no clients", async () => {
	const response = await request({ user: "joe" }, "clients/practice-types", {
		method: "GET",
	});
	assert.equal(response.status, 200);
	const { practice_types } = (await response.json()) as {
		practice_types: { slug: string; label: string; healthcare: boolean }[];
	};
	assert.deepEqual(
		practice_types.find(({ slug }) => slug === "wound_care"),
		{ slug: "wound_care", label: "Wound care", healthcare: true },
	);
	assert.deepEqual(
		practice_types.find(({ slug }) => slug === "other"),
		{
			slug: "other",
			label: "Other",
			healthcare: false,
		},
	);
});

test("Joe or Dell recounts every tile", async () => {
	const { tiles } = await read("owner=dell&tiles=true");
	assert.deepEqual(tiles, {
		all: mix(1),
		national_accounts: { accounts: 1, ...mix(1) },
		practice_types: [{ practice_type: "Veterinary", ...mix(1) }],
		not_set: mix(0),
	});
});

test("Tiles come only when asked, so today's list keeps its shape", async () => {
	assert.equal("tiles" in (await read("")), false);
});

test("A tile's filter lists its clients", async () => {
	const ids = async (query: string) =>
		(await read(query)).rows.map(({ id }) => id).sort();
	assert.deepEqual(
		await ids("practice_type=DENTAL"),
		[open, past, roster, dental].sort(),
	);
	assert.deepEqual(
		await ids("practice_type=Other"),
		[other, nonHealthcare].sort(),
	);
	assert.deepEqual(await ids("practice_type="), [unset]);
	assert.deepEqual(await ids("practice_type=Wound+care"), []);
	assert.deepEqual(await ids("national_account=any"), [open, vet].sort());
	assert.deepEqual(
		await ids(`national_account=${brand.toUpperCase()}`),
		[open, vet].sort(),
	);
	assert.deepEqual(await ids(`national_account=${randomUUID()}`), []);
});

test("A signed-in partner gets a field error for an unlisted practice type", async () => {
	const correlationId = randomUUID();
	const response = await request(
		{ user: "joe" },
		"clients?practice_type=Example+unlisted+type",
		{ method: "GET", headers: { "x-correlation-id": correlationId } },
		{ DIRECTORY_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 400);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "invalid_field_value",
		fields: ["practice_type"],
		correlation_id: correlationId,
	});
});

test("Open deal lists the clients counted by their board", async () => {
	const { rows, total } = await read("status=active_deal");
	assert.equal(total, (await read("tiles=true")).tiles.all.open_deal);
	assert.deepEqual(rows.map(({ id }) => id).sort(), [open, dental].sort());
	const national = await read("national_account=any&status=active_deal");
	assert.deepEqual(
		national.rows.map(({ id }) => id),
		[open],
	);
});

test("Client row status and deal links agree with the board", async () => {
	const { rows } = await read("contract=vendor-directory.v2");
	const rowOf = (id: string) => {
		const row = rows.find((row) => row.id === id);
		assert.ok(row);
		return row;
	};
	for (const id of [vet, unset, other]) {
		assert.equal(rowOf(id).recorded_status, "roster");
		assert.deepEqual(rowOf(id).active_deals, []);
	}
	assert.equal(rowOf(past).recorded_status, "past_client");
	assert.deepEqual(rowOf(past).active_deals, []);
	assert.equal(rowOf(open).recorded_status, "active_deal");
	assert.deepEqual(rowOf(open).active_deals, [
		{ id: open, name: "Example National Deal" },
	]);
	assert.equal(rowOf(dental).recorded_status, "active_deal");
	assert.deepEqual(rowOf(dental).active_deals, [
		{ id: dental, name: "Example Open Deal" },
		{ id: secondDentalDeal, name: "Example Second Open Deal" },
	]);
});

test("No deal yet lists the clients the tiles count there", async () => {
	const { rows, total } = await read(
		"practice_type=Dental&status=no_deal_yet&tiles=true",
	);
	assert.deepEqual(
		rows.map(({ id }) => id),
		[roster],
	);
	assert.equal(
		total,
		(await read("practice_type=Dental&tiles=true")).tiles.all.no_deal_yet,
	);
});

test("Clients sort by status, owner and territory", async () => {
	const order = async (sort: string) =>
		(await read(`sort=${sort}`)).rows.map(({ id }) => id);
	assert.deepEqual((await order("status")).slice(0, 3), [open, dental, past]);
	assert.deepEqual(
		(await order("owner")).slice(0, -1).sort(),
		[open, past, roster, dental, unset, other, nonHealthcare].sort(),
	);
	assert.equal((await order("owner")).at(-1), vet);
	assert.deepEqual((await order("territory")).slice(0, 2), [past, dental]);
});

test("The old-table read refuses the tile filters", async () => {
	const response = await request(
		{ user: "joe" },
		"clients?practice_type=Dental",
		{ method: "GET" },
		{ DIRECTORY_READ_SCHEMA: "" },
	);
	assert.equal(response.status, 400);
	assert.partialDeepStrictEqual(await response.json(), {
		detail: { parameter: "practice_type", reason: "unsupported" },
	});
});

test("The old-table read refuses No deal yet", async () => {
	const response = await request(
		{ user: "joe" },
		"clients?status=no_deal_yet",
		{ method: "GET" },
		{ DIRECTORY_READ_SCHEMA: "" },
	);
	assert.equal(response.status, 400);
	assert.partialDeepStrictEqual(await response.json(), {
		detail: { parameter: "status", reason: "unsupported" },
	});
});

test("A practice type falls in one client tile group", () => {
	const groups = {
		chiropractic: ["Chiropractic", "Chiro"],
		dental: [
			"Dental",
			"General dentist",
			"Orthodontics",
			"Endodontics",
			"Periodontics",
			"Prosthodontics",
			"Pediatric dentistry",
			"Oral surgery",
		],
		veterinary: ["Veterinary", "Vet"],
		optometry: ["Optometry", "Optical"],
		wellness: ["Wellness", "Med spa", "Medspa", "Aesthetics", "IV therapy"],
		medical: [
			"Dermatology",
			"Primary care",
			"Family medicine",
			"Internal medicine",
			"Physical therapy",
			"Occupational therapy",
			"Wound care",
			"Urgent care",
			"Cardiology",
			"Orthopedics",
			"Podiatry",
			"ENT",
			"Behavioral health",
			"Mental health",
			"Pediatrics",
			"OB/GYN",
			"Ophthalmology",
			"Nephrology",
			"Medical",
			"Healthcare",
			"Clinic",
			"Physician",
		],
	};
	for (const [group, verticals] of Object.entries(groups))
		for (const vertical of verticals)
			assert.equal(clientTileGroupOf(false, vertical, null), group, vertical);
	for (const vertical of [null, "", "  ", "Other", "Example finance"])
		assert.equal(clientTileGroupOf(false, vertical, null), null);
});

test("A national account outranks its practice type, and a blank type falls back to specialty", () => {
	assert.equal(clientTileGroupOf(true, "Dental", null), "national");
	assert.equal(clientTileGroupOf(true, null, null), "national");
	assert.equal(clientTileGroupOf(false, null, "Chiropractic"), "chiropractic");
	assert.equal(clientTileGroupOf(false, " ", "Dermatology"), "medical");
	assert.equal(clientTileGroupOf(false, "Other", "Dermatology"), null);
});

test("Each client row and drawer carries its national account flag and tile group", async () => {
	const { rows } = await read("");
	const groupOf = (id: string) => {
		const row = rows.find((row) => row.id === id);
		assert.ok(row);
		return [row.is_national_account, row.client_tile_group];
	};
	assert.deepEqual(groupOf(open), [true, "national"]);
	assert.deepEqual(groupOf(vet), [true, "national"]);
	assert.deepEqual(groupOf(dental), [false, "dental"]);
	assert.deepEqual(groupOf(unset), [false, null]);
	assert.deepEqual(groupOf(other), [false, null]);
	assert.deepEqual(groupOf(nonHealthcare), [false, null]);
	for (const [id, flag, group] of [
		[open, true, "national"],
		[dental, false, "dental"],
		[unset, false, null],
	] as const) {
		const response = await request(
			{ user: "joe" },
			`clients/${id}`,
			{ method: "GET" },
			{ DIRECTORY_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200, await response.clone().text());
		assert.partialDeepStrictEqual(await response.json(), {
			record: { is_national_account: flag, client_tile_group: group },
		});
	}
});
