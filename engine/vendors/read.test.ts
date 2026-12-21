import assert from "node:assert/strict";
import { test } from "node:test";
import { CompiledQuery, Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { PAGE_SIZE } from "../clients/read.ts";
import type { DB } from "../next-database.d.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { readWithPlans } from "../test-read-plan.ts";
import worker from "../test-worker.ts";
import { readNextVendor, readNextVendorList } from "./read.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("the vendor card reads eligible contacts, effective holds and only the viewer's outreach session", async () => {
	const door = doorTest();
	await door.setup();
	try {
		const [joe, dell, vendor, ada, jo, former, future, empty] = [
			901, 902, 930, 931, 932, 933, 934, 935,
		].map(id);
		await door.db.query(
			`begin;
			set engine.job = 'old_system';
			insert into party (id, kind, name) values
				('${joe}', 'person', 'Example Partner A'), ('${dell}', 'person', 'Example Partner B'),
				('${vendor}', 'company', 'Example Firm'), ('${ada}', 'person', 'Example Ada'),
				('${jo}', 'person', 'Example Jo'), ('${former}', 'person', 'Example Former'),
				('${future}', 'person', 'Example Future'), ('${empty}', 'person', 'Example Empty');
			insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
			insert into role (slug, label) values ('vendor', 'Vendor');
			insert into party_role (party_id, role) values ('${vendor}', 'vendor'), ('${empty}', 'vendor');
			insert into party_company (person_id, company_id, started_on, ended_on) values
				('${ada}', '${vendor}', current_date - 1, null), ('${jo}', '${vendor}', null, current_date + 1),
				('${former}', '${vendor}', null, current_date), ('${future}', '${vendor}', current_date + 1, null),
				('${empty}', '${vendor}', null, null);
			insert into party_email (party_id, address, label) values
				('${vendor}', 'office@example.test', 'work'), ('${ada}', 'ada@example.test', 'work'),
				('${jo}', 'jo@example.test', 'work'), ('${former}', 'former@example.test', 'work'),
				('${future}', 'future@example.test', 'work');
			insert into do_not_contact (party_id, reason, until_date) values
				('${ada}', 'Example expired hold', current_date - 1);
			commit;`,
		);
		const drawer = async (viewer: string, vendorId = vendor) => {
			const response = await door.request(
				{ user: viewer },
				`vendors/${vendorId}?contract=vendor-directory.v2`,
				{ method: "GET" },
				{},
			);
			assert.equal(response.status, 200);
			const { record } = await response.json<{
				record: { outreach: unknown };
			}>();
			return record.outreach;
		};
		const idle = { state: "idle", conversation_id: null, completed_at: null };
		const available = {
			readiness: "ready",
			hold_reason: null,
			eligible_contacts: [
				{ contact_id: ada, name: "Example Ada", email: "ada@example.test" },
				{ contact_id: jo, name: "Example Jo", email: "jo@example.test" },
			],
		};
		assert.deepEqual(await drawer("joe"), { ...idle, ...available });
		assert.deepEqual(await drawer("joe", empty), {
			...idle,
			readiness: "no_email",
			hold_reason: null,
			eligible_contacts: [],
		});
		const conversation_id = id(951);
		await door.db.query(
			`with chat as (
				insert into doc_conversation (id, owner_user_id) values ($1, $2) returning *
			), turn as (
				insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
				select id, owner_user_id, 1, gen_random_uuid(), 'example', 'Draft a sample email', 'queued' from chat
			)
			insert into doc_skill_session (conversation_id, owner_user_id, skill, vendor_id)
			select id, owner_user_id, 'vendor_outreach', $3 from chat`,
			[conversation_id, joe, vendor],
		);
		assert.deepEqual(await drawer("joe"), {
			...available,
			...idle,
			state: "working",
			conversation_id,
		});
		assert.deepEqual(await drawer("dell"), { ...idle, ...available });

		await door.db.query(
			`update doc_turn set state = 'answered', answer = '{"kind":"clarification"}'
			where conversation_id = $1`,
			[conversation_id],
		);
		assert.deepEqual(await drawer("joe"), {
			...available,
			...idle,
			state: "needs_input",
			conversation_id,
		});
		await door.db.query(
			`update doc_turn set answer = '{"kind":"answer"}' where conversation_id = $1`,
			[conversation_id],
		);
		await door.db.query(
			`update doc_skill_session set completed_position = 1, completed_at = '2026-11-29T18:00:00Z'
			where conversation_id = $1`,
			[conversation_id],
		);
		assert.deepEqual(await drawer("joe"), {
			...available,
			state: "done",
			conversation_id,
			completed_at: "2026-11-29T18:00:00+00:00",
		});
		assert.deepEqual(await drawer("dell"), { ...idle, ...available });

		await door.db.query(
			`update do_not_contact set until_date = current_date where party_id = $1`,
			[ada],
		);
		assert.deepEqual(await drawer("dell"), {
			...idle,
			...available,
			eligible_contacts: available.eligible_contacts.slice(1),
		});
		await door.db.query(
			"insert into do_not_contact (party_id, reason) values ($1, 'Example contact hold')",
			[jo],
		);
		const blocked = { ...idle, readiness: "blocked", eligible_contacts: [] };
		assert.deepEqual(await drawer("dell"), {
			...blocked,
			hold_reason: "Example expired hold",
		});
		await door.db.query(
			"insert into do_not_contact (party_id, reason) values ($1, 'Example firm hold')",
			[vendor],
		);
		assert.deepEqual(await drawer("dell"), {
			...blocked,
			hold_reason: "Example firm hold",
		});
		assert.deepEqual(await drawer("dell", empty), {
			...blocked,
			hold_reason: "Example firm hold",
		});
	} finally {
		await door.cleanup();
	}
});

type PlanNode = {
	"Node Type": string;
	"Relation Name"?: string;
	Filter?: string;
	"Index Cond"?: string;
	"Recheck Cond"?: string;
	"Parent Relationship"?: string;
	"Actual Loops": number;
	"Shared Hit Blocks": number;
	"Shared Read Blocks": number;
	Plans?: PlanNode[];
};

function planNodes(plan: PlanNode): PlanNode[] {
	return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}

function objects(value: unknown) {
	assert.ok(Array.isArray(value) && value.every(isArguments));
	return value;
}

test("the Vendors list and drawer keep the same revisions and activity", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(() => door.cleanup());
	const [
		renamed,
		edited,
		survivor,
		withoutHistory,
		removedCategory,
		mergeWithoutMove,
		unedited,
		duplicate,
		duplicateWithoutMove,
		joe,
	] = [
		id(1),
		id(2),
		id(3),
		id(4),
		id(5),
		id(6),
		id(7),
		id(898),
		id(899),
		id(901),
	] as const;
	const [core, attributed, olderContact, email, tiedCall, note] = [
		id(26),
		id(27),
		id(28),
		id(1002),
		id(1001),
		id(1003),
	] as const;

	await door.db.query(`
		select set_config('engine.user_id', '${joe}', true);
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into role (slug, label) values ('vendor', 'Vendor'), ('contact', 'Contact');
		insert into role (slug, label, category_of)
			select 'category_' || n, 'Example category ' || n, 'vendor'
			from generate_series(1, 21) n;
		insert into party (id, kind, name)
			select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
				'person', 'Example Vendor ' || lpad(n::text, 3, '0')
			from generate_series(1, 317) n;
		insert into party_role (party_id, role)
			select id, 'vendor' from party where id <> '${joe}';
		insert into party (id, kind, name) values
			('${duplicate}', 'person', 'Example Duplicate'),
			('${duplicateWithoutMove}', 'person', 'Example Other Duplicate');
		insert into party_role (party_id, role) values
			('${removedCategory}', 'category_1'), ('${duplicate}', 'vendor'),
			('${duplicate}', 'category_2'), ('${duplicateWithoutMove}', 'vendor');
		update party_role set relationship_level = 3 where party_id = '${core}' and role = 'vendor';
		update party_role set created_at = now() - interval '180 days'
			where party_id in ('${id(29)}', '${id(30)}') and role = 'vendor';
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal (id, name, owner_user_id)
			select id, 'Example Deal ' || name, '${joe}'
			from party where id between '${id(1)}' and '${id(40)}';
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-02-01', 'closed' from deal;
		insert into deal_party (deal_id, party_id, role, created_at)
			select id, id, 'vendor', case when id = '${id(40)}'
				then '2026-01-02'::timestamptz else '2026-01-01'::timestamptz end from deal;
		insert into activity (id, kind, happened_at, from_party_id, summary)
			select party_id, 'call', '2026-02-01 12:00Z', party_id, 'Example ordinary call'
			from party_role where role = 'vendor' and party_id < '${duplicate}';
		insert into activity (id, kind, happened_at, from_party_id, summary) values
			('${email}', 'email', '2026-02-02 02:00Z', '${core}', ''),
			('${tiedCall}', 'call', '2026-02-02 02:00Z', '${core}', 'Example tied call'),
			('${note}', 'note', '2026-02-03 12:00Z', '${core}', null),
			('${id(1004)}', 'call', now() - interval '1 day', '${id(29)}', 'Example sender-only call');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', 'example-message', 'example@example.test', 'Example subject', 'Example body');
		insert into activity_about (activity_id, party_id) values
			('${email}', '${core}'), ('${email}', '${attributed}'), ('${id(1004)}', '${id(30)}');
		insert into activity (kind, happened_at, from_party_id, summary)
			select 'note', '2026-02-03 12:00Z', '${olderContact}', 'Example newer note'
			from generate_series(1, 20);
		analyze;
		delete from change where table_name = 'party_role'
			and record = jsonb_build_object('party_id', '${withoutHistory}'::uuid, 'role', 'vendor');
	`);
	const getNext = async (path: string) => {
		const response = await door.request(
			{ user: "joe" },
			`vendors${path}`,
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		const body: unknown = await response.json();
		assert.ok(isArguments(body));
		return body;
	};
	const revisionOf = (row: unknown) => {
		assert.ok(isArguments(row) && typeof row.revision === "string");
		return row.revision;
	};
	const drawerRevision = async (partyId: string) =>
		revisionOf(
			(await getNext(`/${partyId}?contract=vendor-directory.v1`)).record,
		);

	const beforeRename = await drawerRevision(renamed);
	const beforeEdit = await drawerRevision(edited);
	const beforeDelete = await drawerRevision(removedCategory);
	const beforeMerge = await drawerRevision(survivor);
	const beforeMergeWithoutMove = await drawerRevision(mergeWithoutMove);
	await door.db.query(`
		select set_config('engine.user_id', '${joe}', true);
		update party set name = 'Example Vendor Renamed' where id = '${renamed}';
		update party_role set offers = 'Example services'
			where party_id = '${edited}' and role = 'vendor';
		delete from party_role where party_id = '${removedCategory}' and role = 'category_1';
		select merge_party('${duplicate}', '${survivor}');
		insert into party_role (party_id, role) values ('${survivor}', 'contact');
		select merge_party('${duplicateWithoutMove}', '${mergeWithoutMove}');
	`);

	await t.test(
		"the list matches the drawer through edits, merges and missing history",
		async () => {
			const afterEdit = await drawerRevision(edited);
			const afterCategoryDelete = await drawerRevision(removedCategory);
			const afterMerge = await drawerRevision(survivor);
			assert.notEqual(afterEdit, beforeEdit);
			assert.notEqual(afterCategoryDelete, beforeDelete);
			assert.notEqual(afterMerge, beforeMerge);
			assert.equal(await drawerRevision(duplicate), afterMerge);

			const { rows, total } = await getNext(
				"?markets=true&contract=vendor-directory.v1&sort=name",
			);
			assert.equal(total, 317);
			assert.ok(Array.isArray(rows));
			assert.equal(rows.length, total);
			assert.partialDeepStrictEqual(rows[0], { id: edited, markets: [] });
			for (const [partyId, revision] of [
				[renamed, beforeRename],
				[edited, afterEdit],
				[removedCategory, afterCategoryDelete],
				[survivor, afterMerge],
				[mergeWithoutMove, beforeMergeWithoutMove],
				[withoutHistory, "0"],
				[unedited, await drawerRevision(unedited)],
			] as const) {
				assert.equal(await drawerRevision(partyId), revision, partyId);
				assert.equal(
					revisionOf(
						rows.find((row) => isArguments(row) && row.id === partyId),
					),
					revision,
					partyId,
				);
			}
		},
	);

	await t.test(
		"each page keeps contact dates and deduplicated recent entries",
		async () => {
			const list = "?contract=vendor-directory.v1&sort=relationship";
			const first = await getNext(list);
			const second = await getNext(`${list}&page=2`);
			assert.equal(first.total, 317);
			assert.equal(second.total, 317);
			const firstRows = objects(first.rows);
			const secondRows = objects(second.rows);
			assert.deepEqual(
				firstRows.map((row) => row.id),
				[core, ...Array.from({ length: 24 }, (_, i) => id(i + 2))],
			);
			assert.deepEqual(
				secondRows.map((row) => row.id),
				Array.from({ length: 25 }, (_, i) => id(i + 27)),
			);
			const [coreRow] = firstRows;
			const [attributedRow, olderContactRow, senderOnly, filed] = secondRows;
			assert.ok(
				coreRow && attributedRow && olderContactRow && senderOnly && filed,
			);
			for (const row of [coreRow, attributedRow, olderContactRow]) {
				const { record } = await getNext(
					`/${row.id}?contract=vendor-directory.v1`,
				);
				assert.partialDeepStrictEqual(record, {
					revision: row.revision,
					last_touch: row.last_touch,
					relationship: row.relationship,
				});
			}
			const emailEntry = {
				id: email,
				kind: "email",
				when: "2026-02-02T02:00:00+00:00",
				summary: "Example subject",
				detail: null,
			};
			assert.equal(coreRow.last_touch, "2026-02-01");
			assert.ok(isArguments(coreRow.relationship));
			assert.equal(coreRow.relationship.last_contacted_at, emailEntry.when);
			assert.equal(coreRow.relationship.last_contact_note, "Example subject");
			const coreEntries = objects(coreRow.relationship.recent_entries);
			assert.deepEqual(
				coreEntries.map((entry) => entry.id),
				[note, email, tiedCall, core],
			);
			assert.deepEqual(coreEntries[1], emailEntry);

			assert.ok(
				isArguments(attributedRow.relationship) &&
					isArguments(olderContactRow.relationship),
			);
			assert.deepEqual(
				objects(attributedRow.relationship.recent_entries)[0],
				emailEntry,
			);
			assert.equal(
				olderContactRow.relationship.last_contact_note,
				"Example ordinary call",
			);
			const newerNotes = objects(olderContactRow.relationship.recent_entries);
			assert.equal(newerNotes.length, 20);
			assert.ok(newerNotes.every((entry) => entry.kind === "note"));
			assert.equal(senderOnly.last_touch, filed.last_touch);
			assert.equal(senderOnly.quiet, true);
			assert.equal(filed.quiet, false);

			const lastDeal = await getNext(
				"?contract=vendor-directory.v1&sort=last_deal_desc",
			);
			assert.ok(Array.isArray(lastDeal.rows));
			assert.partialDeepStrictEqual(lastDeal.rows[0], {
				id: id(40),
				last_deal_at: "2026-01-02T00:00:00+00:00",
			});
		},
	);

	await t.test(
		"the protected plans batch list activity and scope drawer audit and phase work",
		async (t) => {
			const queries: { sql: string; parameters: readonly unknown[] }[] = [];
			const pool = new pg.Pool({ connectionString: door.readerUrl });
			const db = new Kysely<DB>({
				dialect: new PostgresDialect({ pool }),
				log: (event) => {
					if (
						event.level === "query" &&
						event.query.sql.includes(' as "revision"')
					)
						queries.push(event.query);
				},
			});
			try {
				await db
					.transaction()
					.setAccessMode("read only")
					.execute(async (tx) => {
						await sql`set local role engine_reader`.execute(tx);
						await sql`set local search_path = next_partner, next, pg_temp`.execute(
							tx,
						);
						await sql`select set_config('engine.user_id', ${joe}, true)`.execute(
							tx,
						);
						const listed = await readNextVendorList(
							tx,
							"joe",
							{
								dataset: "vendors",
								contract: "vendor-directory.v1",
								scope: "team",
								q: null,
								owner: "all",
								territory: null,
								sort: "relationship",
								page: 1,
								page_size: PAGE_SIZE,
								category: null,
								stage: null,
								disposition: null,
							},
							{ observedAt: new Date(0), correlationId: "example" },
							joe,
						);
						assert.equal(listed.rows.length, PAGE_SIZE);
						const drawer = await readNextVendor(
							tx,
							"joe",
							duplicate,
							"vendor-directory.v1",
							{ observedAt: new Date(0), correlationId: "example" },
							joe,
						);
						assert.equal(drawer.record.party_id, survivor);
						assert.equal(queries.length, 2);
						const plans = [];
						for (const query of [...queries]) {
							const { rows } = await tx.executeQuery<{
								"QUERY PLAN": { Plan: PlanNode }[];
							}>(
								CompiledQuery.raw(
									`explain (analyze, buffers, format json, timing off) ${query.sql}`,
									[...query.parameters],
								),
							);
							const plan = rows[0]?.["QUERY PLAN"][0]?.Plan;
							assert.ok(plan);
							plans.push(plan);
						}
						const [listPlan, drawerPlan] = plans;
						assert.ok(listPlan && drawerPlan);
						const scans = (plan: PlanNode, relation: string) =>
							planNodes(plan).filter(
								(node) => node["Relation Name"] === relation,
							);
						const activity = scans(listPlan, "activity");
						const roleAudit = (plan: PlanNode) =>
							scans(plan, "change").filter((node) =>
								[node.Filter, node["Index Cond"], node["Recheck Cond"]].some(
									(condition) =>
										condition?.includes("table_name = 'party_role'"),
								),
							);
						const listAudit = roleAudit(listPlan);
						const audit = roleAudit(drawerPlan);
						const listPhase = scans(listPlan, "deal_phase_change");
						const phase = scans(drawerPlan, "deal_phase_change");
						for (const [label, plan, nodes] of [
							["list activity", listPlan, activity],
							["list audit", listPlan, listAudit],
							["list phase", listPlan, listPhase],
							["drawer audit", drawerPlan, audit],
							["drawer phase", drawerPlan, phase],
						] as const) {
							assert.ok(nodes.length, label);
							t.diagnostic(
								`${label} scan loops ${nodes.map((node) => node["Actual Loops"]).join(", ")}; statement buffers ${plan["Shared Hit Blocks"] + plan["Shared Read Blocks"]}`,
							);
						}
						assert.ok(
							activity.every(
								(node) =>
									node["Node Type"].includes("Index") ||
									node["Actual Loops"] <= 1,
							),
							"activity rescan for every matching vendor",
						);
						assert.deepEqual(
							listAudit.map((node) => node["Actual Loops"]),
							[1],
						);
						assert.deepEqual(
							audit.map((node) => node["Actual Loops"]),
							[1],
						);
						assert.equal(
							listPhase.reduce((sum, node) => sum + node["Actual Loops"], 0),
							PAGE_SIZE,
							"list reads deal counts for vendors outside the page",
						);
						assert.equal(
							phase.reduce((sum, node) => sum + node["Actual Loops"], 0),
							1,
							"drawer reads phases for other vendors",
						);
					});
			} finally {
				await db.destroy();
			}
		},
	);
	await t.test(
		"the plain list reads its page's refs and categories once, not per vendor",
		async () => {
			const vendor = id(10);
			await door.db.query(`
				select set_config('engine.user_id', '${joe}', true);
				insert into outside_id (party_id, source, value) values
					('${vendor}', 'old_system_ref', 'X-1'), ('${vendor}', 'old_system_ref', 'V-9'),
					('${vendor}', 'old_system_ref', 'V-2');
				insert into party_role (party_id, role) values
					('${vendor}', 'category_3'), ('${vendor}', 'category_2');
				insert into territory (id, name) values
					('${id(5001)}', 'Example North'), ('${id(5002)}', 'Example South');
				insert into party_territory (party_id, territory_id) values
					('${vendor}', '${id(5001)}'), ('${vendor}', '${id(5002)}');
			`);
			const south = await getNext("?territory=Example%20South");
			assert.deepEqual(
				objects(south.rows).map((row) => row.id),
				[vendor],
			);
			const { result, plans } = await readWithPlans(
				door.readerUrl,
				joe,
				(tx) =>
					readNextVendorList(
						tx,
						"joe",
						{
							dataset: "vendors",
							scope: "team",
							q: null,
							owner: "all",
							territory: null,
							sort: "name",
							page: 1,
							page_size: PAGE_SIZE,
							category: null,
							stage: null,
							disposition: null,
						},
						{ observedAt: new Date(0), correlationId: "example" },
						joe,
					),
				(statement) => statement.sql.includes(' as "revision"'),
			);
			const rows = objects(result.rows);
			assert.partialDeepStrictEqual(
				rows.find((row) => row.id === vendor),
				{ ref: "V-2", recorded_category: "category_2" },
			);
			assert.partialDeepStrictEqual(
				rows.find((row) => row.id !== vendor),
				{
					recorded_category: null,
				},
			);
			assert.ok(rows.every((row) => row.id === vendor || row.ref === row.id));
			const [plan] = plans;
			assert.ok(plan && plans.length === 1);
			const repeated = planNodes(plan).filter(
				(node) =>
					node["Actual Loops"] > 1 &&
					(node["Node Type"] === "Limit" ||
						node["Parent Relationship"] === "SubPlan" ||
						node["Parent Relationship"] === "InitPlan"),
			);
			assert.deepEqual(
				repeated.map((node) => [node["Node Type"], node["Actual Loops"]]),
				[],
				"a lookup runs once per listed vendor",
			);
		},
	);
});

// No server listens there, so a query that parses is refused as unavailable.
const get = (
	search: string,
	database = "postgres://made-up@127.0.0.1:1/none",
) =>
	worker.request(
		`https://app.example.test/api/engine/vendors${search}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug: "joe", display: "Example Partner" },
						csrf_token: "made-up-csrf",
					}),
			},
			DATABASE: { connectionString: database },
		},
	);

test("the vendor list refuses client keys and bad vendor filters with the old bodies", async () => {
	const invalid = (detail: object) => ({ error: "QUERY_INVALID", detail });
	const cases: [string, number, object][] = [
		["?status=x", 400, invalid({ parameter: "status", reason: "unsupported" })],
		[`?territory=${"x".repeat(81)}`, 400, invalid({ parameter: "territory" })],
		["?territory=a%01b&sort=x", 400, invalid({ parameter: "territory" })],
		[
			"?category=-x",
			400,
			invalid({ parameter: "category", reason: "malformed" }),
		],
		["?stage=a%20b", 400, invalid({ parameter: "stage", reason: "malformed" })],
		[
			"?disposition=a/b",
			400,
			invalid({ parameter: "disposition", reason: "malformed" }),
		],
		[
			"?quiet=yes",
			400,
			invalid({ parameter: "quiet", reason: "unsupported_value" }),
		],
		[
			`?sort=territory&territory=${" x".repeat(40)}`,
			503,
			{ error: "DEPENDENCY_UNAVAILABLE" },
		],
	];
	for (const [search, status, expected] of cases) {
		const response = await get(search);
		assert.deepEqual(
			[response.status, await response.text()],
			[status, JSON.stringify(expected)],
			search,
		);
	}
});

test("a vendor's details refuse paths that are not one vendor with the old bodies", async () => {
	const notFound = JSON.stringify({ error: "not_found" });
	for (const path of [
		"/x",
		`/${id(1)}/`,
		`/%30${id(1).slice(1)}`,
		`/${id(1)}%2F`,
	]) {
		const response = await get(path);
		assert.deepEqual([response.status, await response.text()], [404, notFound]);
	}
	const response = await get(`/${id(1)}?q=x`);
	assert.deepEqual(await response.json(), {
		error: "QUERY_INVALID",
		detail: { parameter: "q", reason: "unsupported" },
	});
});

// An org vendor whose people are two named members and one blank name. The
// first member's latest finding verifies an office; the second's is internal.
