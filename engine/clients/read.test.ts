import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Dataset } from "../../shared/directory.ts";
import {
	isRelationshipClient,
	type RelationshipNetwork,
} from "../../shared/relationships.ts";
import { doorTest } from "../test-door.ts";

// Load the App validator at runtime because the Engine compiler has no DOM types.
const {
	validListPayload,
	validRecordPayload,
}: {
	validListPayload(
		payload: unknown,
		dataset: Dataset,
	): payload is { rows: object[] };
	validRecordPayload(
		payload: unknown,
		dataset: Dataset,
		id: string,
		options: { people: boolean },
	): boolean;
} = await import(
	import.meta.resolve("../../app/src/ui/js/workspace-business-model.ts")
);

const { db, setup, cleanup, request } = doorTest();
const joe = randomUUID();
const party = randomUUID();
const dealClient = randomUUID();
const leaseClient = randomUUID();
const noteOnly = randomUUID();
const openDeal = randomUUID();
const closedDeal = randomUUID();
const email = randomUUID();
const dealCall = randomUUID();
const clientMeeting = randomUUID();
const note = randomUUID();
const mail = randomUUID();
const lease = randomUUID();
const oldVersion = randomUUID();
const currentVersion = randomUUID();
const property = randomUUID();
const document = randomUUID();
const confirmedDate = randomUUID();
const today = "(now() at time zone 'America/Chicago')::date";
const contract = "contract=vendor-directory.v2";
const checkIn = "check_in=1";
const keys = ["last_touch", "next_date", "next_date_label"];

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role values ('client', 'Client'), ('vendor', 'Vendor');
		insert into phase values ('research', 'Research'), ('closed', 'Closed');
		insert into how_found values ('referral', 'Referral');
		insert into deal_reason values ('renewal', 'Renewal');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner'),
			('${party}', 'company', 'Example Apple'),
			('${dealClient}', 'company', 'Example Birch'),
			('${leaseClient}', 'company', 'Example Cedar'),
			('${noteOnly}', 'company', 'Example Dogwood');
		update party set how_found = 'referral' where id <> '${joe}';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values
			('${party}', 'client'), ('${dealClient}', 'client'),
			('${leaseClient}', 'client'), ('${noteOnly}', 'client'),
			('${party}', 'vendor');
		insert into client (party_id, owner_user_id)
			select party_id, '${joe}' from party_role where role = 'client';
		insert into deal (id, name, owner_user_id) values
			('${openDeal}', 'Example Open Deal', '${joe}'),
			('${closedDeal}', 'Example Closed Deal', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${openDeal}', '${dealClient}', 'client'), ('${closedDeal}', '${leaseClient}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${openDeal}', '2026-01-01', 'research'), ('${closedDeal}', '2026-01-02', 'closed');
		insert into activity (id, kind, happened_at, from_party_id) values
			('${email}', 'email', '2026-01-30 05:30Z', '${party}'),
			('${dealCall}', 'call', '2026-01-12 18:00Z', null),
			('${clientMeeting}', 'meeting', '2026-02-02 18:00Z', null),
			('${note}', 'note', '2026-01-15 05:30Z', null),
			(gen_random_uuid(), 'note', '2026-01-16 05:30Z', '${noteOnly}'),
			('${mail}', 'mail', '2026-02-01 18:00Z', null);
		insert into activity_about (activity_id, deal_id, party_id) values
			('${dealCall}', '${openDeal}', null), ('${clientMeeting}', null, '${leaseClient}'),
			('${note}', '${openDeal}', null), ('${note}', null, '${noteOnly}'),
			('${mail}', null, '${party}');
		insert into next_step (what, party_id, deal_id, due_on, resolution) values
			('Example client step', '${party}', null, ${today} + 5, null),
			('Example open deal step', null, '${openDeal}', ${today} + 2, null),
			('Example closed deal step', null, '${closedDeal}', ${today}, null),
			('Example past step', '${party}', null, ${today} - 1, null),
			('Example completed step', '${party}', null, ${today}, 'done');
		insert into property (id, address) values ('${property}', '10 Example Road');
		insert into lease (id, party_id, property_id) values ('${lease}', '${leaseClient}', '${property}');
		update deal set reason = 'renewal', renews_lease_id = '${lease}' where id = '${closedDeal}';
		insert into document (id, name, r2_key, r2_bucket, content_type)
			values ('${document}', 'Example lease', 'example-lease', 'deal_documents', 'application/pdf');
		insert into lease_version (id, lease_id, version, document_id, expiration_on) values
			('${oldVersion}', '${lease}', 1, '${document}', ${today} + 1),
			('${currentVersion}', '${lease}', 2, '${document}', ${today} + 10);
		insert into lease_option (lease_version_id, number, kind, notice_on, terms)
			values ('${currentVersion}', 1, 'renewal', ${today} + 4, 'Example option');
		insert into critical_date (deal_id, due_on, kind, source, lease_version_id) values
			('${closedDeal}', ${today}, 'other', 'Example proposal', null),
			('${openDeal}', ${today} + 3, 'lease_end', 'Example confirmation', null),
			('${closedDeal}', ${today} + 1, 'lease_end', 'Example confirmation', '${oldVersion}');
		insert into critical_date (id, deal_id, due_on, kind, source)
			values ('${confirmedDate}', '${closedDeal}', ${today}, 'other', 'Example confirmation');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${joe}', true);
		update critical_date set status = 'open'
			where source = 'Example confirmation';
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const get = (path: string) => request({ user: "joe" }, path, { method: "GET" });

test("the App accepts Engine directory rows and rejects extra fields", async () => {
	for (const [dataset, query] of [
		["clients", ""],
		["clients", contract],
		["clients", checkIn],
		["clients", `${contract}&${checkIn}`],
		["vendors", ""],
		["vendors", "contract=vendor-directory.v1&markets=true"],
	] as const) {
		const path = `${dataset}?${query}`;
		const response = await get(path);
		assert.equal(response.status, 200, path);
		const payload: unknown = await response.json();
		assert.ok(validListPayload(payload, dataset), `App rejected ${path}`);
		const [first, ...rows] = payload.rows;
		assert.ok(first, `Engine returned no rows for ${path}`);
		assert.equal(
			validListPayload(
				{ ...payload, rows: [{ ...first, unmapped_field: null }, ...rows] },
				dataset,
			),
			false,
			path,
		);
	}
});

test("the App accepts Engine directory detail and rejects extra fields", async () => {
	for (const [dataset, query, people, expectPhones] of [
		["clients", "", false, false],
		["clients", `${contract}&cross_roles=true`, false, false],
		["clients", "contract=vendor-directory.v3&cross_roles=true", false, true],
		["vendors", "", false, false],
		["vendors", "contract=vendor-directory.v3&cross_roles=true", true, false],
	] as const) {
		const path = `${dataset}/${party}?${query}`;
		const response = await get(path);
		assert.equal(response.status, 200, path);
		const payload = (await response.json()) as {
			record: Record<string, unknown>;
		};
		assert.equal("phones" in payload.record, expectPhones, path);
		assert.ok(
			validRecordPayload(payload, dataset, party, { people }),
			`App rejected ${path}`,
		);
		assert.equal(
			validRecordPayload(
				{ ...payload, record: { ...payload.record, unmapped_field: null } },
				dataset,
				party,
				{ people },
			),
			false,
			path,
		);
	}
});

async function list(query: string) {
	const response = await get(`clients?${query}`);
	assert.equal(response.status, 200);
	return (await response.json()) as {
		query: Record<string, unknown>;
		rows: Record<string, unknown>[];
		total: number;
	};
}

test("client check-in is a list-only opt-in and keeps the existing row and query shapes", async () => {
	for (const query of ["", contract, `${contract}&tiles=true`]) {
		const payload = await list(query);
		assert.ok(payload.rows.length > 0);
		assert.ok(payload.rows.every((row) => keys.every((key) => !(key in row))));
		assert.equal("check_in" in payload.query, false);
	}
	const record = await get(`clients/${party}?${contract}`);
	assert.equal(record.status, 200);
	const detail = (await record.json()) as { record: Record<string, unknown> };
	assert.ok(keys.every((key) => !(key in detail.record)));
	assert.equal((await get(`clients/${party}?${checkIn}`)).status, 400);
	assert.equal((await get("clients?check_in=0")).status, 400);
	assert.equal((await get("clients?sort=last_contact")).status, 400);
	const { rows } = await list(`${contract}&${checkIn}`);
	assert.ok(rows.every((row) => keys.every((key) => key in row)));
});

test("the Relationships Clients category includes a directory client who is also a vendor", async () => {
	const [clients, network] = await Promise.all([
		list(contract),
		get("relationships?contract=relationship-network.v1"),
	]);
	assert.equal(network.status, 200);
	const graph: RelationshipNetwork = await network.json();
	assert.equal(clients.total, 4);
	assert.equal(
		graph.nodes.find((node) => node.record_id === party)?.kind,
		"vendor",
	);
	assert.equal(graph.nodes.filter(isRelationshipClient).length, clients.total);
});

test("a client's filed note counts as a logged touch", async () => {
	const { rows } = await list(checkIn);
	assert.equal(
		rows.find(({ id }) => id === noteOnly)?.last_touch,
		"2026-01-15",
	);
});

test("client check-in combines contact and deadline evidence and orders the list", async () => {
	const {
		rows: [dates],
	} = await db.query(`select (${today})::text as today,
		(${today} + 2)::text as open_step, (${today} + 5)::text as party_step,
		(${today} + 4)::text as option_notice, (${today} + 10)::text as lease_end`);
	const { rows } = await list(checkIn);
	assert.deepEqual(
		rows.map(({ id, last_touch, next_date, next_date_label }) => [
			id,
			last_touch,
			next_date,
			next_date_label,
		]),
		[
			[party, "2026-01-29", dates.party_step, "Next step"],
			[dealClient, "2026-01-14", dates.open_step, "Next step"],
			[leaseClient, "2026-02-02", dates.today, "Critical date"],
			[noteOnly, "2026-01-15", null, null],
		],
	);
	for (const [sort, expected] of [
		["last_contact", [dealClient, noteOnly, party, leaseClient]],
		["next_date", [leaseClient, dealClient, party, noteOnly]],
	] as const) {
		const answer = await list(`${checkIn}&sort=${sort}`);
		assert.equal(answer.query.sort, sort);
		assert.deepEqual(
			answer.rows.map(({ id }) => id),
			expected,
		);
	}

	await db.query(`begin;
		select set_config('engine.user_id', '${joe}', true);
		update critical_date set status = 'dropped', resolution_reason = 'Example change'
			where id = '${confirmedDate}';
		commit;`);
	const leaseRow = async () =>
		(await list(checkIn)).rows.find(({ id }) => id === leaseClient);
	assert.partialDeepStrictEqual(await leaseRow(), {
		next_date: dates.option_notice,
		next_date_label: "Option notice",
	});

	await db.query(`begin;
		select set_config('engine.user_id', '${joe}', true);
		insert into lease_version (lease_id, version, document_id, expiration_on)
			values ('${lease}', 3, '${document}', ${today} + 10);
		commit;`);
	assert.partialDeepStrictEqual(await leaseRow(), {
		next_date: dates.lease_end,
		next_date_label: "Lease end",
	});
});
