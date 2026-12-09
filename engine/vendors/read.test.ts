import assert from "node:assert/strict";
import { test } from "node:test";
import { CompiledQuery, Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { withSnapshot } from "../../scripts/test-database.ts";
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
				{ DIRECTORY_READ_SCHEMA: "next" },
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
			{ DIRECTORY_READ_SCHEMA: "next" },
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
		// Only the new database knows which vendors are quiet.
		[
			"?quiet=true",
			400,
			invalid({ parameter: "quiet", reason: "unsupported" }),
		],
		[
			"?no_category=true",
			400,
			invalid({ parameter: "no_category", reason: "unsupported" }),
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

const SEED = `
insert into actor (id, slug, kind, display_name) values
	('${id(901)}', 'joe', 'human', 'Example'), ('${id(902)}', 'dell', 'human', 'Example');
insert into contact_state (slug, label, contactable, sort) values ('active', 'Example', true, 1);
insert into vendor_category values ('lender', 'Example lender', 2), ('architect', 'Example architect', 1);
insert into vendor_stage values ('warm', 'Example warm', 1);
insert into vendor_disposition values ('active', 'Example active', true, 1);
insert into vendor_relationship_level values (1, 'Example one', 'Example note');
insert into party (id, kind, name, ref, created_by, updated_by)
	select n::uuid, 'person', name, ref, '${id(901)}', '${id(901)}' from (values
		('${id(101)}', 'Example Beta', 'P-1'), ('${id(102)}', 'example alpha', null),
		('${id(103)}', 'Example Gamma', null), ('${id(104)}', 'Example Merged', null)) v(n, name, ref);
insert into vendor (id, vendor_ref, party_id, category, category_slug, territory, owner_id,
	verticals, stage, relationship_level, deal_history_verified_at, created_by, updated_by, updated_at)
	values
	('${id(1)}', 'V-1', '${id(101)}', 'lender', null, 'Austin', '${id(901)}', '{Dental,Ortho}',
		'warm', 1, '2024-01-01 00:00:00+00', '${id(901)}', '${id(901)}', '2026-01-02 03:04:05.123456+00'),
	('${id(2)}', null, '${id(102)}', 'legacy-x', null, null, null, null,
		null, null, null, '${id(901)}', '${id(901)}', '2026-01-01 00:00:00+00'),
	('${id(3)}', null, '${id(103)}', 'Lender', 'architect', 'Boston', '${id(902)}', '{}',
		null, null, null, '${id(901)}', '${id(901)}', '2026-01-01 00:00:00+00'),
	('${id(4)}', null, '${id(104)}', 'lender', null, 'Zed', null, null,
		null, null, null, '${id(901)}', '${id(901)}', '2026-01-01 00:00:00+00');
update vendor set merged_into = '${id(1)}' where id = '${id(4)}';
`;

async function seed(database: string, rows: string) {
	const admin = new pg.Client({ connectionString: database });
	await admin.connect();
	try {
		await admin.query(rows);
	} finally {
		await admin.end();
	}
}

const unrated = {
	coverage_verified_at: null,
	deals_referred: null,
	deals_worked: null,
	won: null,
	lost: null,
	first_worked_at: null,
	last_contacted_at: null,
	last_contact_note: null,
	override: null,
	recent_entries: [],
	introductions: [],
	computed_tier: "Unrated",
	win_rate: null,
	formula_version: "vendor-trust.v1",
};

const row = (n: number, name: string, fields: object) => ({
	id: id(n),
	ref: null,
	name,
	party_kind: "person",
	city: null,
	state: null,
	recorded_category: "lender",
	recorded_category_label: "Example lender",
	recorded_stage: null,
	recorded_stage_label: null,
	recorded_disposition: "active",
	recorded_disposition_label: "Example active",
	relationship_level: null,
	relationship_level_label: null,
	referral_active: null,
	is_target: false,
	out_of_market: false,
	last_touch: null,
	relationship: unrated,
	vertical: null,
	deal_type: "Example lender",
	last_deal_at: null,
	territory: null,
	owner_label: null,
	owned_by_viewer: false,
	updated_at: "2026-01-01T00:00:00+00:00",
	...fields,
});

test("the vendor list answers the old JSON for its rows, facets, filters and legacy shape", () =>
	withSnapshot(async (database) => {
		await seed(database, SEED);
		const ask = async (search: string) => {
			const response = await get(search, database);
			const text = await response.text();
			assert.equal(response.status, 200, text);
			return { text, json: JSON.parse(text) };
		};
		const ids = async (search: string) =>
			(await ask(`?contract=vendor-directory.v1&${search}`)).json.rows.map(
				(r: { id: string }) => r.id,
			);

		const { text, json } = await ask("?contract=vendor-directory.v1");
		for (const listed of json.rows) {
			assert.equal("recorded_disposition_workable" in listed, false);
		}
		assert.equal(
			text,
			JSON.stringify({
				viewer: "joe",
				dataset: "vendors",
				query: {
					dataset: "vendors",
					contract: "vendor-directory.v1",
					scope: "team",
					q: null,
					owner: "all",
					territory: null,
					sort: "name",
					page: 1,
					page_size: 25,
					category: null,
					stage: null,
					disposition: null,
				},
				total: 3,
				page: 1,
				page_size: 25,
				page_count: 1,
				out_of_range: false,
				rows: [
					row(2, "example alpha", {
						recorded_category: "legacy-x",
						recorded_category_label: null,
						deal_type: null,
					}),
					row(1, "Example Beta", {
						ref: "V-1",
						recorded_stage: "warm",
						recorded_stage_label: "Example warm",
						relationship_level: 1,
						relationship_level_label: "Example one",
						relationship: {
							...unrated,
							coverage_verified_at: "2024-01-01T00:00:00+00:00",
							deals_referred: 0,
							deals_worked: 0,
							won: 0,
							lost: 0,
							computed_tier: "Trial",
						},
						vertical: "Dental, Ortho",
						territory: "Austin",
						owned_by_viewer: true,
						updated_at: "2026-01-02T03:04:05.123456+00:00",
					}),
					row(3, "Example Gamma", {
						recorded_category: "architect",
						recorded_category_label: "Example architect",
						deal_type: "Example architect",
						territory: "Boston",
					}),
				],
				facets: {
					categories: [
						{ slug: "architect", label: "Example architect" },
						{ slug: "lender", label: "Example lender" },
					],
					stages: [{ slug: "warm", label: "Example warm" }],
					dispositions: [
						{ slug: "active", label: "Example active", workable: true },
					],
					territories: [
						{ slug: "Austin", label: "Austin" },
						{ slug: "Boston", label: "Boston" },
					],
				},
				partial: {
					kind: "unlabelled_recorded_codes",
					count: 1,
					fields: ["recorded_category"],
					note: "Some entries use a code that is not in the current list of options. The stored value is shown exactly as it is, and has not been renamed.",
				},
				recorded_field_note:
					"Stage, disposition and relationship level are what someone entered on this record. They are shown as entered, and they are not proof of a commitment either way.",
				source: {
					...json.source,
					source: "vendor",
					source_ref:
						"vendor+party+vendor_category+vendor_stage+vendor_disposition",
				},
			}),
		);

		const legacy = (await ask("")).json;
		assert.deepEqual(Object.keys(legacy.facets), [
			"categories",
			"stages",
			"dispositions",
		]);
		const {
			relationship,
			vertical,
			deal_type,
			last_deal_at,
			territory,
			...kept
		} = row(2, "", {});
		assert.deepEqual(Object.keys(legacy.rows[0]), Object.keys(kept));

		assert.deepEqual(await ids("sort=last_deal_desc"), [id(2), id(1), id(3)]);

		assert.deepEqual(await ids("sort=territory"), [id(1), id(3), id(2)]);
		assert.deepEqual(await ids("territory=Austin"), [id(1)]);
		assert.deepEqual(await ids("territory=austin"), []);
		assert.deepEqual(await ids("category=architect"), [id(3)]);
		assert.deepEqual(await ids("q=v-1"), [id(1)]);
		assert.deepEqual(await ids("q=p-1&scope=mine"), [id(1)]);
		assert.deepEqual(await ids("owner=dell&stage=any"), [id(3)]);
	}));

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
const PEOPLE = `
insert into party (id, kind, name, org_id, created_by, updated_by)
	select n::uuid, kind, name, org::uuid, '${id(901)}', '${id(901)}' from (values
		('${id(105)}', 'org', 'Example Firm', null),
		('${id(107)}', 'person', 'Example Ann', '${id(105)}'),
		('${id(106)}', 'person', 'Example Zed', '${id(105)}'),
		('${id(108)}', 'person', '  ', '${id(105)}')) v(n, kind, name, org);
insert into vendor (id, party_id, category, created_by, updated_by) values
	('${id(5)}', '${id(105)}', 'lender', '${id(901)}', '${id(901)}');
insert into record_flag (id, subject_type, subject_id, kind, value, source, observed_at, created_by)
	select n::uuid, 'party', subject::uuid, 'address', value::jsonb, 'Example source', at::timestamptz, '${id(901)}'
	from (values
		('${id(301)}', '${id(106)}', '2026-01-01 00:00:00+00', '{"found": true, "epistemic_status": "source_backed",
			"location_type": "office", "street_address": "1 Example St", "city": "Springfield", "state": "TX"}'),
		('${id(302)}', '${id(106)}', '2025-01-01 00:00:00+00', '{"found": false}'),
		('${id(303)}', '${id(107)}', '2026-01-01 00:00:00+00', '{"found": true, "internal": true}')) v(n, subject, at, value);
`;

const OLD_KEYS =
	"id ref name party_kind city state county title phone cell email contact_state contact_state_reason contact_state_until contact_state_cadence recorded_category recorded_category_label recorded_stage recorded_stage_label recorded_disposition recorded_disposition_label relationship_level relationship_level_label relationship_level_note verticals territory offers seeking rivalry_group originated referral_active is_target out_of_market last_touch relationship loan_programs intro_notes links_label owner_label owned_by_viewer record_version created_at updated_at";
// The same keys, and people, in the order PostgreSQL's jsonb keeps them.
const JSONB_KEYS =
	"id ref cell city name email phone state title county offers people seeking is_target territory verticals created_at last_touch originated party_kind updated_at intro_notes links_label owner_label relationship contact_state loan_programs out_of_market rivalry_group record_version recorded_stage owned_by_viewer referral_active recorded_category relationship_level contact_state_until contact_state_reason recorded_disposition recorded_stage_label contact_state_cadence recorded_category_label relationship_level_note relationship_level_label recorded_disposition_label";

// A person and its research, in jsonb's key order.
const finding = (status: string, n?: number) => ({
	status,
	expires_on: null,
	finding_id: n ? id(n) : null,
	observed_at: n ? "2026-01-01T00:00:00+00:00" : null,
});
const person = (
	n: number,
	name: string,
	company: object | null,
	research: object,
	office: object | null = null,
) => ({
	office,
	company,
	contact: {
		id: id(n),
		cell: null,
		name,
		email: null,
		phone: null,
	},
	research,
});

test("a vendor's details answer the old JSON, and v2 adds its people in jsonb's key order", () =>
	withSnapshot(async (database) => {
		await seed(database, SEED + PEOPLE);
		const ask = async (path: string, status = 200) => {
			const response = await get(path, database);
			const text = await response.text();
			assert.equal(response.status, status, text);
			return JSON.parse(text);
		};
		const v1 = await ask(
			`/${id(1).toUpperCase()}?contract=vendor-directory.v1`,
		);
		assert.equal("recorded_disposition_workable" in v1.record, false);
		// Every key in the old order, then the ones this vendor fills.
		const record: Record<string, unknown> = {
			...Object.fromEntries(OLD_KEYS.split(" ").map((key) => [key, null])),
			id: id(1),
			ref: "V-1",
			name: "Example Beta",
			party_kind: "person",
			contact_state: "active",
			recorded_category: "lender",
			recorded_category_label: "Example lender",
			recorded_stage: "warm",
			recorded_stage_label: "Example warm",
			recorded_disposition: "active",
			recorded_disposition_label: "Example active",
			relationship_level: 1,
			relationship_level_label: "Example one",
			relationship_level_note: "Example note",
			verticals: ["Dental", "Ortho"],
			territory: "Austin",
			is_target: false,
			out_of_market: false,
			relationship: {
				...unrated,
				coverage_verified_at: "2024-01-01T00:00:00+00:00",
				deals_referred: 0,
				deals_worked: 0,
				won: 0,
				lost: 0,
				computed_tier: "Trial",
			},
			owned_by_viewer: true,
			record_version: 1,
			created_at: v1.record.created_at,
			updated_at: "2026-01-02T03:04:05.123456+00:00",
		};
		assert.equal(JSON.stringify(v1.record), JSON.stringify(record));
		assert.equal(v1.partial, null);

		const { relationship, loan_programs, territory, ...legacy } = record;
		assert.equal(
			JSON.stringify((await ask(`/${id(1)}`)).record),
			JSON.stringify({ ...legacy, territory }),
		);

		const v2 = (await ask(`/${id(1)}?contract=vendor-directory.v2`)).record;
		assert.equal(Object.keys(v2).join(" "), JSONB_KEYS);
		assert.equal(
			Object.keys(v2.relationship).join(" "),
			"won lost override deals_worked introductions deals_referred recent_entries first_worked_at last_contact_note last_contacted_at coverage_verified_at computed_tier win_rate formula_version",
		);
		assert.deepEqual(v2, {
			...record,
			people: [person(101, "Example Beta", null, finding("not_researched"))],
		});

		const company = { id: id(105), name: "Example Firm" };
		const people = [
			person(106, "Example Zed", company, finding("office_verified", 301), {
				city: "Springfield",
				state: "TX",
				source: "Example source",
				expires_on: null,
				finding_id: id(301),
				observed_at: "2026-01-01T00:00:00+00:00",
				street_address: "1 Example St",
			}),
			person(107, "Example Ann", company, finding("needs_review", 303)),
		];
		const firm = await ask(`/${id(5)}?contract=vendor-directory.v2`);
		assert.equal(JSON.stringify(firm.record.people), JSON.stringify(people));
		const listed = await ask("?contract=vendor-directory.v2&q=firm");
		assert.equal(JSON.stringify(listed.rows[0].people), JSON.stringify(people));
		assert.equal(listed.query.contract, "vendor-directory.v2");
		assert.equal(
			(await ask("?contract=vendor-directory.v1&q=firm")).rows[0].people,
			undefined,
		);

		for (const missing of [id(4), id(999)])
			assert.deepEqual(
				await ask(`/${missing}?contract=vendor-directory.v2`, 404),
				{
					error: "RECORD_NOT_FOUND",
				},
			);
	}));
