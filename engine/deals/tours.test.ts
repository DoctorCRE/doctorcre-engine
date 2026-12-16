import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "../test-copy.ts";
import { type Caller, doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";

const { db, setup, cleanup, save, request, readerUrl } = doorTest();
const [joe, dell, deal, otherDeal, planned, cancelled, completed, meeting] =
	Array.from({ length: 8 }, () => randomUUID());
const [earlier, earlierMeeting] = [randomUUID(), randomUUID()];
const property = randomUUID();
const client = randomUUID();
const owner = { user: "joe" };
const partner = { user: "dell" };
const path = `deals/${deal}/tours`;
const otherPath = `deals/${otherDeal}/tours`;
const fields = { planned_on: "2026-12-01", stops: [{ property_id: property }] };
const key = () => ({ idempotency_key: randomUUID() });

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into role (slug, label) values ('client', 'Client');
		insert into phase values ('touring', 'Touring');
		insert into deal_kind values ('lease', 'Lease');
		insert into document_kind values ('lease', 'Lease');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Alex Example'), ('${dell}', 'person', 'Blair Example');
		insert into party (id, kind, name, how_found)
			values ('${client}', 'company', 'Example Clinic', 'inbound');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${joe}'), ('${otherDeal}', 'Sample Deal', '${dell}');
		insert into deal_party (deal_id, party_id, role) values ('${otherDeal}', '${client}', 'client');
		insert into property (id, address) values ('${property}', '1 Example Way');
		insert into tour_plan (id, deal_id, planned_on) values
			('${planned}', '${deal}', '2026-12-01'), ('${cancelled}', '${deal}', '2026-12-02'),
			('${completed}', '${deal}', '2026-12-03'), ('${earlier}', '${deal}', '2026-11-02');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${planned}', '${property}', 1), ('${cancelled}', '${property}', 1), ('${completed}', '${property}', 1),
			('${earlier}', '${property}', 1);
		update property set address = '10 Example Way' where id = '${property}';
		update tour_plan set cancelled_at = now() where id = '${cancelled}';
		insert into activity (id, kind, happened_at) values
			('${meeting}', 'meeting', '2026-11-20 15:00Z'), ('${earlierMeeting}', 'meeting', '2026-11-02 16:30Z');
		insert into activity_about (activity_id, deal_id, property_id) values
			('${meeting}', '${deal}', null), ('${meeting}', null, '${property}'), ('${earlierMeeting}', '${deal}', null);
		update tour_plan set completed_activity_id = '${meeting}' where id = '${completed}';
		update tour_plan set completed_activity_id = '${earlierMeeting}' where id = '${earlier}';
		commit;`);
});
after(cleanup);

async function openAppDeal(name: string) {
	const [status, created] = await save(owner, "deals", {
		...key(),
		name,
		client_id: client,
		owner: owner.user,
		phase: "touring",
		kind: "lease",
	});
	assert.equal(status, 201, JSON.stringify(created));
	assert.ok(typeof created.deal_id === "string");
	return created.deal_id;
}

async function fileDealEmail(deal: string, evidence: string) {
	const activity_id = randomUUID();
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		"insert into activity (id, kind, happened_at) values ($1, 'email', '2026-12-02T16:00Z')",
		[activity_id],
	);
	await db.query(
		`insert into email (activity_id, sender, subject, body, message_id)
			values ($1, 'sender@example.test', 'Example deal email', $2, $3)`,
		[activity_id, evidence, `<${activity_id}@example.test>`],
	);
	await db.query(`insert into email_mailbox (activity_id, user_id) values ('${activity_id}', '${joe}');
		insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${deal}');
		commit;`);
	return activity_id;
}

async function recordTourOffer(deal: string, property_id: string) {
	const evidence = "The client has sent an offer.";
	const activity_id = await fileDealEmail(deal, evidence);
	return save(
		{ job: "mail_capture", for_user: owner.user },
		`/jobs/deals/${deal}/auto-offers`,
		{
			...key(),
			activity_id,
			evidence,
			property_id,
			from_party_id: client,
			from_role: "client",
		},
	);
}

async function recordTourLease(deal: string, property_id: string) {
	const dealPath = `deals/${deal}`;
	const document = randomUUID();
	const activity = await fileDealEmail(deal, "Attached is the signed lease.");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
		values ('${document}', '${deal}', 'Example lease.pdf', 'example/${document}', 'application/pdf', repeat('a', 64), 42, 'lease');
		insert into email_document (email_activity_id, document_id) values ('${activity}', '${document}');
		commit;`);
	const [extracted, extraction] = await save(
		{ job: "mail_capture", for_user: owner.user },
		`${dealPath}/documents/${document}/extractions`,
		{
			...key(),
			method: "pdf_text",
			extractor_version: "pdf-v1",
			model: null,
			text_format_version: "pages-v1",
			pages: [
				[
					"LEASE AGREEMENT",
					"Execution Date: December 2, 2026",
					"Commencement Date: January 1, 2027",
					"Expiration Date: December 31, 2029",
					"LANDLORD: Example Owner",
					"By: /s/ Example Owner",
					"TENANT: Example Clinic",
					"By: /s/ Example Tenant",
				].join("\n"),
			],
		},
	);
	assert.equal(extracted, 201, JSON.stringify(extraction));
	assert.partialDeepStrictEqual(extraction, { candidate: { executed: true } });
	return save(owner, `${dealPath}/leases`, {
		...key(),
		base_version: null,
		document_id: document,
		property_id,
		suite_ids: [],
		terms: {
			executed_on: "2026-12-02",
			commencement_on: "2027-01-01",
			expiration_on: "2029-12-31",
		},
		options: [],
	});
}

test("record an offer against a new building toured on an App-created deal", async () => {
	const deal = await openAppDeal("Example Offer Deal");
	const [status, plan] = await save(partner, `deals/${deal}/tours`, {
		...key(),
		planned_on: fields.planned_on,
		stops: [{ address: "90 Example Way" }],
	});
	assert.equal(status, 201, JSON.stringify(plan));
	assert.ok(Array.isArray(plan.stops));
	const [offered, offer] = await recordTourOffer(
		deal,
		plan.stops[0].property_id,
	);
	assert.equal(offered, 200, JSON.stringify(offer));
	assert.equal(offer.status, "saved");
});

test("record a lease for an existing building added twice and keep its link when the stops are removed", async () => {
	const deal = await openAppDeal("Example Lease Deal");
	const dealPath = `deals/${deal}`;
	const tours = `${dealPath}/tours`;
	const [created, plan] = await save(partner, tours, {
		...key(),
		...fields,
		stops: [...fields.stops, { property_id: property.toUpperCase() }],
	});
	assert.equal(created, 201, JSON.stringify(plan));
	const [leased, lease] = await recordTourLease(deal, property);
	assert.equal(leased, 201, JSON.stringify(lease));

	const [edited, revised] = await save(owner, `${tours}/${plan.id}`, {
		...key(),
		planned_on: fields.planned_on,
		revision: plan.revision,
		stops: [{ address: "91 Example Way" }],
	});
	assert.equal(edited, 200, JSON.stringify(revised));
	assert.ok(Array.isArray(revised.stops));
	assert.equal(revised.stops.length, 1);
	assert.equal(revised.stops[0].address, "91 Example Way");
	const page = await request(
		owner,
		dealPath,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(page.status, 200);
	assert.partialDeepStrictEqual(await page.json(), {
		properties: [{ id: property }, { id: revised.stops[0].property_id }],
	});
	const { rows } = await db.query(
		`select link.action, link.changed_by_user_id, exists (
			select from change stop where stop.table_name = 'tour_stop' and stop.action = 'insert'
				and stop.record = jsonb_build_object('tour_plan_id', $3::uuid, 'position', 1)
				and stop.saved_in = link.saved_in
		) as saved_with_stop
		from change link where link.table_name = 'deal_property'
			and link.record = jsonb_build_object('deal_id', $1::uuid, 'property_id', $2::uuid)`,
		[deal, property, plan.id],
	);
	assert.deepEqual(rows, [
		{ action: "insert", changed_by_user_id: dell, saved_with_stop: true },
	]);
});

test("record an offer and a lease for a building first added when marking the tour done", async () => {
	const deal = await openAppDeal("Example Completed Tour Deal");
	const tours = `deals/${deal}/tours`;
	const [created, plan] = await save(owner, tours, { ...key(), ...fields });
	assert.equal(created, 201, JSON.stringify(plan));
	const address = "92 Example Way";
	const [completed, visit] = await save(
		partner,
		`${tours}/${plan.id}/complete`,
		{
			...key(),
			revision: plan.revision,
			happened_at: "2026-12-02T17:00:00Z",
			visited_stops: [...fields.stops, { address }],
		},
	);
	assert.equal(completed, 200, JSON.stringify(visit));
	const [listed, tourList] = await save(owner, tours, {}, "GET");
	assert.equal(listed, 200, JSON.stringify(tourList));
	assert.ok(Array.isArray(tourList.past_tours));
	const completedTour = tourList.past_tours.find(
		(tour) => tour.activity_id === visit.activity_id,
	);
	const building = completedTour?.properties.find(
		(property: { address: string }) => property.address === address,
	);
	assert.ok(typeof building?.property_id === "string");
	const property_id = building.property_id;
	const [offered, offer] = await recordTourOffer(deal, property_id);
	const [leased, lease] = await recordTourLease(deal, property_id);
	assert.deepEqual(
		[offered, leased],
		[200, 201],
		JSON.stringify({ offer, lease }),
	);
	assert.equal(offer.status, "saved");

	const { rows } = await db.query(
		`select link.action, link.changed_by_user_id
		from change link join change visit using (saved_in)
		where link.table_name = 'deal_property'
			and link.record = jsonb_build_object('deal_id', $1::uuid, 'property_id', $2::uuid)
			and visit.table_name = 'activity' and visit.action = 'insert'
			and visit.record = jsonb_build_object('id', $3::uuid)`,
		[deal, property_id, visit.activity_id],
	);
	assert.deepEqual(rows, [{ action: "insert", changed_by_user_id: dell }]);
});

test("both partners see the deal's planned tours and its past tours newest first, and jobs cannot list them", async () => {
	for (const caller of [owner, partner]) {
		assert.deepEqual(await save(caller, path, {}, "GET"), [
			200,
			{
				tours: [
					{
						id: planned,
						planned_on: fields.planned_on,
						planned_start_time: null,
					},
				],
				past_tours: [
					{
						id: completed,
						activity_id: meeting,
						happened_at: "2026-11-20T15:00:00.000Z",
						properties: [
							{ property_id: property, address: "10 Example Way", name: null },
						],
					},
					{
						id: earlier,
						activity_id: earlierMeeting,
						happened_at: "2026-11-02T16:30:00.000Z",
						properties: [],
					},
				],
			},
		]);
	}
	assert.equal((await save({ job: "agent" }, path, {}, "GET"))[0], 404);
});

test("reopen an older plan with unknown times and the current property facts", async () => {
	const tour = `${path}/${planned}`;
	const [status, plan] = await save(partner, tour, {}, "GET");
	assert.equal(status, 200);
	assert.equal(plan.planned_on, fields.planned_on);
	assert.equal(plan.planned_start_time, null);
	assert.deepEqual(plan.stops, [
		{
			property_id: property,
			position: 1,
			address: "10 Example Way",
			name: null,
			planned_start_time: null,
		},
	]);
	assert.equal(
		(await save(partner, `${otherPath}/${planned}`, {}, "GET"))[0],
		404,
	);
	const edit = { ...key(), ...fields, revision: plan.revision };
	const [editedStatus, receipt] = await save(partner, tour, edit);
	assert.equal(editedStatus, 200);
	assert.deepEqual(receipt, {
		id: planned,
		revision: receipt.revision,
		planned_on: fields.planned_on,
		planned_start_time: null,
		notes: null,
		stops: plan.stops,
	});
	assert.deepEqual(await save(partner, tour, edit), [
		200,
		{ ...receipt, replayed: true },
	]);
});

test("Joe and Dell save, reopen and replay the exact timed print snapshots", async () => {
	const draft = {
		...key(),
		...fields,
		planned_start_time: "09:00",
		notes: "Bring the plans",
		stops: [
			{ property_id: property, planned_start_time: "09:15" },
			{
				address: "20 Example Way",
				name: "Sample Center",
				planned_start_time: "10:30",
			},
		],
	};
	const [status, created] = await save(owner, otherPath, draft);
	assert.equal(status, 201);
	assert.equal(typeof created.id, "string");
	assert.ok(typeof created.revision === "number" && created.revision > 0);
	assert.ok(Array.isArray(created.stops));
	const newProperty = created.stops[1].property_id;
	assert.equal(typeof newProperty, "string");
	assert.notEqual(newProperty, property);
	const firstSnapshot = {
		id: created.id,
		revision: created.revision,
		planned_on: draft.planned_on,
		planned_start_time: "09:00",
		notes: "Bring the plans",
		stops: [
			{
				property_id: property,
				position: 1,
				address: "10 Example Way",
				name: null,
				planned_start_time: "09:15",
			},
			{
				property_id: newProperty,
				position: 2,
				address: "20 Example Way",
				name: "Sample Center",
				planned_start_time: "10:30",
			},
		],
	};
	assert.deepEqual(created, firstSnapshot);
	const savedPath = `${otherPath}/${created.id}`;
	const detail = {
		deal_id: otherDeal,
		completed_activity_id: null,
		cancelled_at: null,
	};
	assert.partialDeepStrictEqual(await save(partner, savedPath, {}, "GET"), [
		200,
		{ ...firstSnapshot, ...detail },
	]);
	const [listStatus, list] = await save(partner, otherPath, {}, "GET");
	assert.equal(listStatus, 200);
	assert.ok(Array.isArray(list.tours));
	assert.deepEqual(
		list.tours.find(({ id }) => id === created.id),
		{
			id: created.id,
			planned_on: draft.planned_on,
			planned_start_time: "09:00",
		},
	);
	const edit = {
		...key(),
		planned_on: "2026-12-05",
		planned_start_time: "23:59",
		revision: created.revision,
		stops: [
			{ property_id: newProperty, planned_start_time: "00:00" },
			{ property_id: property, planned_start_time: null },
		],
	};
	const [editedStatus, edited] = await save(partner, savedPath, edit);
	assert.equal(editedStatus, 200);
	assert.ok(
		typeof edited.revision === "number" && edited.revision > created.revision,
	);
	const secondSnapshot = {
		id: created.id,
		revision: edited.revision,
		planned_on: "2026-12-05",
		planned_start_time: "23:59",
		notes: null,
		stops: [
			{ ...firstSnapshot.stops[1], position: 1, planned_start_time: "00:00" },
			{ ...firstSnapshot.stops[0], position: 2, planned_start_time: null },
		],
	};
	assert.deepEqual(edited, secondSnapshot);
	assert.partialDeepStrictEqual(await save(owner, savedPath, {}, "GET"), [
		200,
		{ ...secondSnapshot, ...detail },
	]);
	const stamps = await db.query(
		"select changed_by_user_id from tour_plan where id = $1",
		[created.id],
	);
	assert.deepEqual(stamps.rows, [{ changed_by_user_id: dell }]);
	await db.query(`begin; set local engine.job = 'old_system';
		update property set name = 'Renamed Center' where id = '${newProperty}'; commit;`);
	assert.deepEqual(await save(owner, otherPath, draft), [
		201,
		{ ...firstSnapshot, replayed: true },
	]);
	assert.deepEqual(await save(partner, savedPath, edit), [
		200,
		{ ...secondSnapshot, replayed: true },
	]);
	assert.equal(
		(
			await db.query("select from property where address = $1", [
				"20 Example Way",
			])
		).rowCount,
		1,
	);
});

test("refuse a stale timed revision without changing the newer plan", async () => {
	const [createdStatus, created] = await save(owner, otherPath, {
		...key(),
		...fields,
		planned_start_time: "08:00",
	});
	assert.equal(createdStatus, 201);
	const savedPath = `${otherPath}/${created.id}`;
	const [updatedStatus, edited] = await save(partner, savedPath, {
		...key(),
		...fields,
		revision: created.revision,
		planned_start_time: "08:30",
	});
	assert.equal(updatedStatus, 200);
	const [staleStatus, refused] = await save(owner, savedPath, {
		...key(),
		...fields,
		revision: created.revision,
		planned_start_time: "09:00",
	});
	assert.deepEqual(
		[staleStatus, refused.error, refused.current_revision],
		[409, "version_conflict", edited.revision],
	);
	assert.partialDeepStrictEqual((await save(owner, savedPath, {}, "GET"))[1], {
		revision: edited.revision,
		planned_start_time: "08:30",
	});
});

test("without a published site both partners can search a linked property and save it", async () => {
	const linkedProperty = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address, name) values ('${linkedProperty}', '40 Fictional Lane', 'Sample Arcade');
		insert into deal_property (deal_id, property_id) values ('${otherDeal}', '${linkedProperty}');
		commit;`);
	const propertyChoice = {
		id: linkedProperty,
		address: "40 Fictional Lane",
		name: "Sample Arcade",
	};
	for (const caller of [owner, partner]) {
		const response = await request(
			caller,
			`deals/${otherDeal}`,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			client_portal_url: null,
			properties: [propertyChoice],
		});
		assert.deepEqual(
			await save(caller, "properties/search?query=arcade", {}, "GET"),
			[200, { properties: [propertyChoice] }],
		);
	}
	const [status, created] = await save(owner, otherPath, {
		...key(),
		planned_on: fields.planned_on,
		planned_start_time: null,
		stops: [{ property_id: linkedProperty }],
	});
	assert.equal(status, 201);
	assert.partialDeepStrictEqual(created, {
		planned_start_time: null,
		stops: [
			{
				property_id: linkedProperty,
				position: 1,
				address: propertyChoice.address,
				name: propertyChoice.name,
				planned_start_time: null,
			},
		],
	});
	assert.partialDeepStrictEqual(
		(await save(partner, `${otherPath}/${created.id}`, {}, "GET"))[1],
		created,
	);
});

test("accept only Central HH:MM planning times on the plan and either kind of stop", async () => {
	const valid = {
		...fields,
		planned_start_time: "00:00",
		stops: [
			{ property_id: property, planned_start_time: "23:59" },
			{ address: "70 Fictional Lane", planned_start_time: "00:00" },
		],
	};
	assert.equal((await save(owner, otherPath, { ...key(), ...valid }))[0], 201);
	for (const planned_start_time of [
		"24:00",
		"12:60",
		"2:30",
		"12:30:00",
		"12:30Z",
		"",
		1230,
	]) {
		for (const bad of [
			{ ...valid, planned_start_time },
			{ ...valid, stops: [{ ...valid.stops[0], planned_start_time }] },
			{ ...valid, stops: [{ ...valid.stops[1], planned_start_time }] },
		]) {
			const [status, body] = await save(owner, otherPath, { ...key(), ...bad });
			assert.deepEqual(
				[status, body.error],
				[400, "invalid_field_value"],
				JSON.stringify(bad),
			);
		}
	}
});

test("the fresh database refuses invalid planning times on plans and stops", async () => {
	await assert.rejects(
		db.query(`set engine.job = 'old_system';
		update tour_plan set planned_start_time = '24:00' where id = '${planned}'`),
		{ code: "23514" },
	);
	await assert.rejects(
		db.query(`set engine.job = 'old_system';
		update tour_stop set planned_start_time = '12:30:00' where tour_plan_id = '${planned}'`),
		{ code: "23514" },
	);
});

test("the planning-time migration keeps old times unknown and can run twice", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query(`
		drop view portal_tours;
		alter table portal_tour_revision drop constraint portal_tour_revision_tour_plan_id_fkey;
		drop function deal_step_evidence(uuid);
		drop table deal_mail_change, tour_stop, tour_plan;
	`);
	await legacy.db.query(await readSchema("add-tour-plans.sql"));
	await legacy.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joe}');
		insert into property (id, address) values ('${property}', '10 Example Way');
		insert into tour_plan (id, deal_id, planned_on) values ('${planned}', '${deal}', '2026-12-01');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${planned}', '${property}', 1);
		commit;`);
	const migration = await readSchema("add-tour-planning-time.sql");
	await legacy.db.query("set search_path = public");
	await legacy.db.query(migration);
	assert.deepEqual((await legacy.db.query("show search_path")).rows, [
		{ search_path: "public" },
	]);
	await legacy.db.query(
		`set search_path = next; set role engine; set engine.user_id = '${joe}'`,
	);
	const times = () =>
		legacy.db.query(`select p.revision, p.planned_start_time as plan_time, s.planned_start_time as stop_time
		from tour_plan p join tour_stop s on s.tour_plan_id = p.id`);
	const before = (await times()).rows;
	assert.deepEqual(before, [{ revision: 2, plan_time: null, stop_time: null }]);
	await assert.rejects(
		legacy.db.query("update tour_plan set planned_start_time = '24:00'"),
		{ code: "23514" },
	);
	await assert.rejects(
		legacy.db.query(`insert into tour_stop (tour_plan_id, property_id, position, planned_start_time)
		values ('${planned}', '${property}', 2, '09:90')`),
		{ code: "23514" },
	);
	await legacy.db.query(`update tour_plan set planned_start_time = '09:00'; delete from tour_stop;
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time)
		values ('${planned}', '${property}', 1, '09:15')`);
	const timed = (await times()).rows;
	assert.deepEqual(timed, [
		{ revision: 5, plan_time: "09:00", stop_time: "09:15" },
	]);
	await legacy.db.query("reset role");
	await legacy.db.query(migration);
	assert.deepEqual((await times()).rows, timed);
});

test("refuse edits to finalized plans or to another deal's tour", async () => {
	for (const id of [cancelled, completed]) {
		const [, plan] = await save(owner, `${path}/${id}`, {}, "GET");
		const [status, body] = await save(partner, `${path}/${id}`, {
			...key(),
			...fields,
			revision: plan.revision,
		});
		assert.deepEqual([status, body.error], [409, "version_conflict"]);
	}
	const [status, body] = await save(partner, `${otherPath}/${planned}`, {
		...key(),
		...fields,
		revision: 1,
	});
	assert.deepEqual([status, body.error], [404, "not_found"]);
});

test("require a valid date and stops, and roll back a property when a stop cannot be saved", async () => {
	for (const invalid of [{ planned_on: "2026-02-30" }, { stops: [] }]) {
		const [status, body] = await save(owner, otherPath, {
			...key(),
			...fields,
			...invalid,
		});
		assert.deepEqual([status, body.error], [400, "invalid_field_value"]);
	}
	const address = "30 Example Way";
	const [status] = await save(owner, otherPath, {
		...key(),
		...fields,
		stops: [{ address }, { property_id: randomUUID() }],
	});
	assert.equal(status, 422);
	assert.equal(
		(await db.query("select from property where address = $1", [address]))
			.rowCount,
		0,
	);
});

const draft = () => ({ ...key(), ...fields });
const statusOf = async (caller: Caller, path: string, body?: object) =>
	(await save(caller, path, body ?? {}, body ? "POST" : "GET"))[0];

async function readOtherDeal() {
	const response = await request(
		owner,
		`deals/${otherDeal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const page = await response.json();
	assert.ok(
		page &&
			typeof page === "object" &&
			"events" in page &&
			"correspondence" in page,
	);
	const { events, correspondence } = page;
	assert.ok(Array.isArray(events) && Array.isArray(correspondence));
	return { events, correspondence };
}

test("complete a tour once with the actual time, distinct visited stops, and parties", async () => {
	const [, created] = await save(owner, otherPath, draft());
	const tour = `${otherPath}/${created.id}`;
	const finish = `${tour}/complete`;
	const happened_at = "2026-12-02T14:30:00-06:00";
	const body = {
		...key(),
		revision: created.revision,
		happened_at,
		party_ids: [joe],
		visited_stops: [
			{ property_id: property },
			{ property_id: property.toUpperCase() },
			{ address: "50 Sample Lane" },
			{ address: " 50 Sample Lane ", name: null },
			{ address: "60 Sample Lane", name: "Sample Center" },
			{ address: "60 Sample Lane", name: "Sample Center" },
		],
	};
	for (const [url, args, expected] of [
		[finish, { ...body, revision: 1 }, 409],
		[finish, { ...body, happened_at: "2026-12-02T14:30" }, 400],
		[
			finish,
			{
				...body,
				visited_stops: [
					{ address: "Never Saved Lane" },
					{ property_id: randomUUID() },
				],
			},
			404,
		],
		[`${path}/${created.id}/complete`, body, 404],
	] as const) {
		assert.equal(await statusOf(owner, url, args), expected);
	}
	assert.equal(
		(await db.query("select from property where address = 'Never Saved Lane'"))
			.rowCount,
		0,
	);
	const [first, second] = await Promise.all([
		save(owner, finish, body),
		save(partner, finish, { ...body, ...key() }),
	]);
	assert.equal(first[0], 200);
	assert.deepEqual(second, first);
	const [, result] = first;
	assert.deepEqual(await save(owner, finish, body), [
		200,
		{ ...result, replayed: true },
	]);
	const newProperties = await db.query(
		"select address, name from property where address in ($1, $2) order by address",
		["50 Sample Lane", "60 Sample Lane"],
	);
	assert.deepEqual(newProperties.rows, [
		{ address: "50 Sample Lane", name: null },
		{ address: "60 Sample Lane", name: "Sample Center" },
	]);
	const [, plan] = await save(partner, tour, {}, "GET");
	assert.equal(plan.completed_activity_id, result.activity_id);
	assert.ok(Array.isArray(plan.stops));
	assert.deepEqual(
		plan.stops.map((stop) => stop.property_id),
		[property],
	);
	const { rows } = await db.query(
		"select party_id from activity_about where activity_id = $1 and party_id is not null",
		[result.activity_id],
	);
	assert.deepEqual(
		new Set(rows.map((row) => row.party_id)),
		new Set([joe, client]),
	);
	const { correspondence } = await readOtherDeal();
	assert.equal(correspondence.length, 1);
	assert.partialDeepStrictEqual(correspondence[0], {
		activity_id: result.activity_id,
		kind: "meeting",
		happened_at: "2026-12-02T20:30:00+00:00",
	});
	assert.deepEqual(
		correspondence[0].properties.map((p: { address: string }) => p.address),
		["10 Example Way", "50 Sample Lane", "60 Sample Lane"],
	);
});

test("cancel a tour into deal history without recording a meeting", async () => {
	const [, created] = await save(owner, otherPath, draft());
	const tour = `${otherPath}/${created.id}`;
	const cancel = `${tour}/cancel`;
	const body = { ...key(), revision: created.revision };
	assert.equal(await statusOf(partner, cancel, { ...body, revision: 1 }), 409);
	assert.equal(
		await statusOf(partner, `${path}/${created.id}/cancel`, body),
		404,
	);
	assert.equal(
		await statusOf(partner, `${path}/${completed}/cancel`, body),
		409,
	);
	const before = await readOtherDeal();
	const [status, result] = await save(partner, cancel, body);
	assert.equal(status, 200);
	assert.deepEqual(await save(partner, cancel, body), [
		200,
		{ ...result, replayed: true },
	]);
	assert.equal(await statusOf(owner, cancel, { ...body, ...key() }), 409);
	assert.equal(
		await statusOf(owner, `${tour}/complete`, {
			...key(),
			revision: result.revision,
			happened_at: "2026-12-02T14:30:00-06:00",
			visited_stops: fields.stops,
		}),
		409,
	);
	const after = await readOtherDeal();
	assert.deepEqual(after.correspondence, before.correspondence);
	const cancellation = after.events.find(
		(event: { verb: string }) => event.verb === "cancel-tour",
	);
	assert.partialDeepStrictEqual(cancellation, {
		actor: "dell",
		activity_id: null,
	});
	const [, active] = await save(owner, otherPath, {}, "GET");
	assert.ok(Array.isArray(active.tours));
	assert.ok(active.tours.every(({ id }) => id !== created.id));
});

test("copy the saved date and stops with current property details and no notes", async () => {
	const [, created] = await save(owner, otherPath, {
		...draft(),
		notes: "Keep this private",
		stops: [{ address: "60 Sample Lane", name: "Old name" }, ...fields.stops],
	});
	await db.query(`begin; set local engine.job = 'old_system';
		update property set address = '61 Sample Lane', name = 'New name'
		where address = '60 Sample Lane'; commit;`);
	assert.deepEqual(
		await save(partner, `${otherPath}/${created.id}/stop-list`, {}, "GET"),
		[
			200,
			{
				text: "December 1, 2026\n\n1. New name, 61 Sample Lane\n2. 10 Example Way",
			},
		],
	);
	assert.equal(await statusOf(partner, `${path}/${created.id}/stop-list`), 404);
});

async function debriefFixture() {
	const [visitNote, skippedNote, revision] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [, plan] = await save(owner, otherPath, {
		...draft(),
		notes: "Bring floor plans",
		stops: [{ address: "81 Example Row" }, { address: "82 Example Row" }],
	});
	assert.ok(Array.isArray(plan.stops));
	const [first, second] = plan.stops;
	const tour = `${otherPath}/${plan.id}`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${first.property_id}');
		insert into portal_property_reaction (deal_id, property_id, party_id, reaction, note, tags) values
			('${otherDeal}', '${second.property_id}', '${joe}', 'love', 'Skipped favorite', '{}'),
			('${otherDeal}', '${first.property_id}', '${dell}', 'pass', 'Few spaces', '{Parking}'),
			('${deal}', '${first.property_id}', '${joe}', 'love', 'Another deal', '{}');
		insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary) values
			('${revision}', '${plan.id}', 1, '{"stops":[{"property_id":"${second.property_id}"},{"property_id":"${first.property_id}"}]}');
		insert into portal_tour_response (tour_revision_id, party_id, response, stop_notes) values
			('${revision}', '${joe}', 'confirmed', '{"1":"Skipped note","2":"Check access"}');
		insert into activity (id, kind, happened_at, summary) values
			('${visitNote}', 'note', '2026-12-02 18:00Z', 'Measure entry'),
			('${skippedNote}', 'note', '2026-12-02 18:00Z', 'Skipped visit');
		insert into activity_about (activity_id, deal_id, property_id) values
			('${visitNote}', '${otherDeal}', null), ('${visitNote}', null, '${first.property_id}'),
			('${skippedNote}', '${otherDeal}', null), ('${skippedNote}', null, '${second.property_id}');
		commit;`);
	const [status] = await save(owner, `${tour}/complete`, {
		...key(),
		revision: plan.revision,
		happened_at: "2026-12-02T17:00:00Z",
		visited_stops: [
			{ property_id: first.property_id },
			{ property_id: first.property_id },
		],
	});
	assert.equal(status, 200);
	const endpoint = `${tour}/debrief`;
	async function read(query = "") {
		const [status, recap] = await save(partner, endpoint + query, {}, "GET");
		assert.equal(status, 200);
		assert.ok(Array.isArray(recap.stops));
		return recap.stops;
	}
	return {
		endpoint,
		read,
		propertyId: first.property_id,
		skippedId: second.property_id,
	};
}

test("skipped stops have no evidence even with a favorite, a note and a published itinerary", async () => {
	const { read, propertyId, endpoint } = await debriefFixture();
	const stops = await read();
	assert.deepEqual(
		stops.map((stop) => stop.property_id),
		[propertyId],
	);
	assert.doesNotMatch(JSON.stringify(stops), /Skipped|Another deal/);
	assert.equal(await statusOf(owner, endpoint.replace(otherPath, path)), 404);
	assert.equal(await statusOf(owner, `${path}/${planned}/debrief`), 404);
	assert.equal(await statusOf({ job: "agent" }, endpoint), 404);
});

test("a pass keeps another respondent's favorite on the shortlist and flags disagreement", async () => {
	const { read, propertyId } = await debriefFixture();
	await db.query(`insert into portal_property_reaction (deal_id, property_id, party_id, reaction)
		values ('${otherDeal}', '${propertyId}', '${joe}', 'love')`);
	const [stop] = await read();
	assert.equal(stop.fit, "Mixed feedback");
	assert.equal(stop.next_round, "shortlist");
	assert.deepEqual(stop.reactions, [
		{ respondent: "Alex Example", reaction: "love", note: null, tags: [] },
		{
			respondent: "Blair Example",
			reaction: "pass",
			note: "Few spaces",
			tags: ["Parking"],
		},
	]);
	assert.match(stop.broker_question, /Parking/);
});

test("repeated notes and reactions stay with one visit, using the respondent's published stop order", async () => {
	const { read, propertyId } = await debriefFixture();
	const duplicate = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at, summary) values ('${duplicate}', 'note', '2026-12-02 18:01Z', 'Measure entry');
		insert into activity_about (activity_id, deal_id, property_id) values
			('${duplicate}', '${otherDeal}', null), ('${duplicate}', null, '${propertyId}');
		update portal_property_reaction set reaction = 'love' where property_id = '${propertyId}' and deal_id = '${otherDeal}';
		commit;`);
	const stops = await read();
	assert.equal(stops.length, 1);
	assert.deepEqual(stops[0].notes, [
		{ respondent: null, note: "Measure entry" },
		{ respondent: "Alex Example", note: "Check access" },
	]);
	assert.equal(stops[0].next_round, "rfp");
});

test("only an explicit drop removes a visited option from the draft, leaving the evidence intact", async () => {
	const { read, propertyId, skippedId, endpoint } = await debriefFixture();
	const [kept] = await read();
	assert.equal(kept.next_round, "shortlist");
	assert.match(kept.follow_up, /before dropping/);
	const [dropped] = await read(`?drop=${propertyId}`);
	assert.equal(dropped.next_round, "drop");
	assert.deepEqual(dropped.reactions, kept.reactions);
	assert.deepEqual(await read(), [kept]);
	assert.equal(await statusOf(owner, `${endpoint}?drop=${skippedId}`), 400);
});

test("route preview uses the existing detail read and leaves human notes and attendance unchanged", async (t) => {
	const [createdStatus, created] = await save(owner, otherPath, {
		...draft(),
		notes: "Private example notes",
		stops: [
			{ property_id: property, planned_start_time: "09:00" },
			{ address: "302 Fictional Avenue", planned_start_time: "09:45" },
		],
	});
	assert.equal(createdStatus, 201);
	const query = new URLSearchParams({
		planning: JSON.stringify({ stops: { 2: { travel_minutes: 10 } } }),
	});
	const {
		result: [status, detail],
		calls,
	} = await countDriverCalls(t, readerUrl, () =>
		save(partner, `${otherPath}/${created.id}?${query}`, {}, "GET"),
	);
	assert.equal(status, 200);
	const reference = await countDriverCalls(t, readerUrl, () =>
		save(partner, `${otherPath}/${created.id}/stop-list`, {}, "GET"),
	);
	assert.equal(reference.result[0], 200);
	assert.equal(calls, reference.calls);
	assert.equal(calls, 6);
	assert.partialDeepStrictEqual(detail, {
		completed_activity_id: null,
		notes: "Private example notes",
		planning: {
			can_finalize: false,
			issues: [{ kind: "travel", from: 1, to: 2 }],
		},
	});
	assert.deepEqual(
		(await db.query("select notes from tour_plan where id = $1", [created.id]))
			.rows,
		[{ notes: "Private example notes" }],
	);
	const [, listing] = await save(owner, otherPath, {}, "GET");
	assert.ok(Array.isArray(listing.past_tours));
	assert.ok(listing.past_tours.every((tour) => tour.id !== created.id));
});
