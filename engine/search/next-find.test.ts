import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { matchingDealSubjects, readNextFind } from "./next-find.ts";
import { searchRecordsQuery } from "./records.ts";

const { db, setup, cleanup, request, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [joe, dell, clinic, lead, vendor, person, deal, copied, oldDeal] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
	id(7),
	id(8),
	id(9),
] as const;
const [copiedClient, copiedLead, dental, dentalGroup] = [
	id(14),
	id(15),
	id(16),
	id(17),
] as const;
const domainName = id(19);
const clientRoleOnly = id(20);
const sameName = [id(21), id(22)];
const privateCall = id(23);
const referencedDeal = id(31);
const rankedLeads = Array.from({ length: 12 }, (_, n) => id(200 + n));
const rankedContacts = [id(212), id(213)];
const rankedName = "Synthetic Ranked Contact";
const [pastCompany, futureCompany, currentCompany] = [id(28), id(29), id(30)];
const blankCompany = id(32);
const [file, sameFile, unfiled, differentFile] = [
	id(24),
	id(25),
	id(26),
	id(27),
];
const search = (query: string, contract?: string) =>
	get(
		"find",
		new URLSearchParams(contract ? { query, contract } : { query }),
		{},
	);
const recent = (query: string, ref?: string, user = "joe") =>
	get("recent-activity", query, {}, ref, undefined, user);

before(async () => {
	await setup();
	await db.query(`
		grant select on all tables in schema public to engine_reader;
		insert into public.actor (id, slug, kind, display_name) values ('${joe}', 'joe', 'human', 'Example Partner One');
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner One'), ('${dell}', 'person', 'Example Partner Two'),
			('${clinic}', 'company', 'Orchard Clinic'), ('${lead}', 'person', 'Orchard Lead'),
			('${vendor}', 'company', 'Orchard Vendor'), ('${person}', 'person', 'Orchard Contact'),
			('${copiedClient}', 'person', 'Sample Practice'), ('${copiedLead}', 'person', 'Sample Prospect'),
			('${dental}', 'person', 'Example Pediatric Dental'), ('${dentalGroup}', 'company', 'Z Example Dental'),
			('${pastCompany}', 'company', 'Expired Client'), ('${futureCompany}', 'company', 'Upcoming Client'),
			('${currentCompany}', 'company', 'Grove Group'), ('${blankCompany}', 'company', ' '),
			('${sameName[0]}', 'person', 'Example Namesake'), ('${sameName[1]}', 'person', 'Example Namesake');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${domainName}', 'company', 'example-company.example', null),
			('${clientRoleOnly}', 'person', 'Garden Practice', 'referral');
		update party set how_found = 'referral' where id in
			('${clinic}', '${lead}', '${copiedClient}', '${copiedLead}', '${dental}', '${dentalGroup}', '${pastCompany}', '${futureCompany}', '${currentCompany}');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values
			('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor'), ('client_contact', 'Client contact');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage) values
			('${clinic}', 'client', null), ('${lead}', 'lead', 'new'), ('${vendor}', 'vendor', null),
			('${copiedClient}', 'client', null), ('${copiedClient}', 'lead', 'new'),
			('${copiedLead}', 'client', null), ('${copiedLead}', 'lead', 'new'),
			('${dental}', 'lead', 'new'), ('${dentalGroup}', 'lead', 'new'),
			('${clientRoleOnly}', 'client', null);
		insert into client (party_id) values ('${clinic}'), ('${copiedClient}'), ('${copiedLead}');
		insert into party_company (person_id, company_id, started_on, ended_on) values
			('${copiedClient}', '${currentCompany}', null, null),
			('${copiedClient}', '${currentCompany}', current_date - 3, null),
			('${copiedClient}', '${pastCompany}', current_date - 1, current_date),
			('${copiedClient}', '${futureCompany}', current_date + 1, null),
			('${copiedClient}', '${blankCompany}', null, null);
		insert into party_role (party_id, role) values ('${pastCompany}', 'client'), ('${futureCompany}', 'client'), ('${currentCompany}', 'client');
		insert into client (party_id) values ('${pastCompany}'), ('${futureCompany}'), ('${currentCompany}');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Orchard Clinic Lease', '${joe}'), ('${copied}', 'Maple Lease', '${joe}'),
			('${referencedDeal}', 'Parcel Lease', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${clinic}', 'client'), ('${deal}', '${lead}', 'client_contact'),
			('${copied}', '${clinic}', 'client'), ('${referencedDeal}', '${clinic}', 'client');
		insert into outside_id (source, value, deal_id) values
			('old_system', '${oldDeal}', '${copied}'),
			('deal_register', 'A0000000-0000-4000-8000-000000000008', '${copied}'),
			('old_system', '${referencedDeal}', '${referencedDeal}'),
			('deal_register', 'D-104', '${referencedDeal}');
		insert into outside_id (source, value, party_id) values
			('old_system_ref', 'V-EXAMPLE', '${vendor}'),
			('old_system_ref', 'C-EXAMPLE', '${copiedClient}'),
			('old_system_ref', 'L-PRACTICE', '${copiedClient}'),
			('old_system_ref', 'P-EXAMPLE', '${copiedClient}'),
			('old_system_ref', 'L-EXAMPLE', '${copiedLead}'),
			('old_system_lead', '${id(18)}', '${dental}');
		insert into party_link (party_id, other_party_id, kind, created_at) values
			('${copiedClient}', '${vendor}', 'knows', '2026-11-02T12:00:00Z'),
			('${copiedClient}', '${clinic}', 'knows', '2026-11-01T12:00:00Z');
		insert into party (id, kind, name, how_found)
			select id, 'person', '${rankedName}', 'referral' from unnest(array['${[...rankedLeads, ...rankedContacts].join("','")}']::uuid[]) id;
		insert into party_role (party_id, role, stage)
			select id, 'lead', 'new' from unnest(array['${rankedLeads.join("','")}']::uuid[]) id;
		insert into party (kind, name)
			select 'person', '${rankedName} ' || n from generate_series(1, 6) n;
		insert into party_link (party_id, other_party_id, kind)
			values ('${rankedLeads.at(-1)}', '${vendor}', 'knows');
		insert into specialty (slug, label) values ('oral_surgery', 'Oral Surgery');
		insert into party_specialty (person_id, specialty) values ('${dental}', 'oral_surgery');
		insert into party_email (party_id, address, label) values
			('${copiedClient}', 'office@practice.example', 'work'),
			('${person}', 'name@practice.example', 'work'),
			('${person}', 'name@practice.x', 'work'),
			('${clinic}', 'office@other.practice.example', 'work');
		insert into party (kind, name)
			select 'person', 'Synthetic Query Plan ' || n from generate_series(1, 25) n;
		update deal set owner_user_id = '${dell}' where id = '${copied}';
		insert into document_kind (slug, label) values ('other', 'Other');
		insert into document
			(id, name, deal_id, kind, r2_bucket, r2_key, content_type, sha256, bytes, note)
		values
			('${file}', 'Layout_50%.pdf', '${deal}', 'other',
				'deal_documents', 'example/first', 'application/pdf', repeat('a', 64), 100, null),
			('${sameFile}', 'Layout_50%.pdf', '${copied}', 'other',
				'deal_documents', 'example/second', 'application/pdf', repeat('b', 64), 100, null),
			('${differentFile}', 'LayoutX500.pdf', '${deal}', 'other',
				'deal_documents', 'example/third', 'application/pdf', repeat('c', 64), 100, 'Example drawing set');
		insert into document (id, name, r2_key) values
			('${unfiled}', 'Layout_50%.pdf', 'example/unfiled');
		insert into document
			(name, deal_id, kind, r2_bucket, r2_key, content_type, sha256, bytes)
		select name, '${deal}', 'other', 'deal_documents', 'example/search/' || name,
			'application/pdf', repeat('d', 64), 100
		from (
			values ('Plan 50%.pdf'), ('Plan 500.pdf'),
				('Intake_form.pdf'), ('IntakeXform.pdf'),
				('Brief' || chr(92) || 'draft.pdf'), ('Briefdraft.pdf')
			union all
			select 'Site Photo ' || n || '.pdf' from generate_series(1, 16) n
		) as files(name);
		insert into activity (id, kind, happened_at, summary) values
			('${id(10)}', 'call', '2026-11-01T12:00:00Z', 'Discussed the site'),
			('${id(11)}', 'email', '2026-11-02T12:00:00Z', null),
			('${id(12)}', 'meeting', '2026-11-03T12:00:00Z', 'Visited the building'),
			('${id(13)}', 'note', '2026-11-04T12:00:00Z', 'Reviewed the floor plan');
		insert into email (activity_id, sender, subject, body, message_id)
			values ('${id(11)}', 'sender@example.test', 'Received the plan', 'Example body', 'example@test');
		insert into activity_about (activity_id, deal_id)
			select id, '${deal}' from activity;
		insert into activity_about (activity_id, party_id) values
			('${id(10)}', '${clinic}'), ('${id(10)}', '${copiedClient}'), ('${id(10)}', '${copiedLead}');
		insert into next_step (deal_id, what, created_at)
			values ('${deal}', 'Send the proposal', '2026-11-05T12:00:00Z');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${joe}', true);
		insert into activity (id, kind, happened_at, summary) values
			('${privateCall}', 'call', '2026-11-06T12:00:00Z', 'Private call about the example practice');
		insert into activity_about (activity_id, party_id) values ('${privateCall}', '${copiedClient}');
	`);
});
after(cleanup);

async function get(
	path: string,
	query: string | URLSearchParams,
	bindings: object,
	ref?: string,
	headers?: HeadersInit,
	user = "joe",
) {
	const params =
		typeof query === "string" ? new URLSearchParams({ query }) : query;
	if (ref !== undefined) params.set("ref", ref);
	const response = await request(
		{ user },
		`${path}?${params}`,
		{ method: "GET", ...(headers && { headers }) },
		bindings,
	);
	const body = await response.json();
	assert.equal(response.status, 200, JSON.stringify(body));
	return body;
}

const searchRecords = (query: string, user = "joe") =>
	get(
		"find",
		query,
		{},
		undefined,
		{ "x-doctorcre-search": "search.v1" },
		user,
	);

test("Global Search finds filed names across both partners' deals", async () => {
	const expected = [
		{
			id: file,
			name: "Layout_50%.pdf",
			deal_id: deal,
			deal_name: "Orchard Clinic Lease",
		},
		{
			id: sameFile,
			name: "Layout_50%.pdf",
			deal_id: copied,
			deal_name: "Maple Lease",
		},
	];
	for (const user of ["joe", "dell"]) {
		assert.deepStrictEqual(await searchRecords(" LAYOUT_50% ", user), {
			schema_version: "search.v1",
			parties: [],
			deals: [],
			files: expected,
			emails: [],
		});
	}
	assert.deepStrictEqual(await searchRecords("layoutx500.pdf"), {
		schema_version: "search.v1",
		parties: [],
		deals: [],
		files: [
			{
				id: differentFile,
				name: "LayoutX500.pdf",
				deal_id: deal,
				deal_name: "Orchard Clinic Lease",
			},
		],
		emails: [],
	});
});

test("Global Search returns no files for blank queries or matches in file notes", async () => {
	for (const query of ["  ", "Example drawing set"]) {
		const result = await searchRecords(query);
		assert.ok(result && typeof result === "object" && "files" in result);
		assert.deepStrictEqual(result.files, []);
	}
});

test("Global Search returns at most 15 matching files", async () => {
	const result = await searchRecords("site photo");
	assert.ok(result && typeof result === "object" && "files" in result);
	assert.ok(Array.isArray(result.files));
	assert.equal(result.files.length, 15);
});

for (const { character, name } of [
	{ character: "percent sign", name: "Plan 50%.pdf" },
	{ character: "underscore", name: "Intake_form.pdf" },
	{ character: "backslash", name: "Brief\\draft.pdf" },
]) {
	test(`Global Search matches a literal ${character} in a filename`, async () => {
		const result = await searchRecords(name);
		assert.ok(result && typeof result === "object" && "files" in result);
		assert.ok(Array.isArray(result.files));
		assert.deepStrictEqual(
			result.files.map((file: { name: string }) => file.name),
			[name],
		);
	});
}

test("Global Search returns a party once with its roles and openable deal matches", async () => {
	assert.partialDeepStrictEqual(await searchRecords("Sample Practice"), {
		schema_version: "search.v1",
		parties: [{ id: copiedClient, name: "Sample Practice", roles: ["client"] }],
		deals: [],
	});
	assert.partialDeepStrictEqual(await searchRecords("Orchard"), {
		parties: [
			{
				id: lead,
				roles: [],
				lead_id: null,
				deals: [{ id: deal, name: "Orchard Clinic Lease" }],
			},
			{
				id: clinic,
				deals: [
					{ id: copied, name: "Maple Lease" },
					{ id: deal, name: "Orchard Clinic Lease" },
				],
			},
			{ id: vendor, roles: ["vendor"] },
			{ id: person, kind: "person", roles: [] },
		],
		deals: [{ id: deal, name: "Orchard Clinic Lease", owner: "joe" }],
	});
	assert.partialDeepStrictEqual(
		await searchRecords("Example Pediatric Dental"),
		{
			parties: [{ id: dental, lead_id: id(18) }],
		},
	);
});

test("Global Search names a person's current companies once", async () => {
	const { parties } = (await searchRecords("Sample Practice")) as {
		parties: { id: string; companies: unknown }[];
	};
	assert.deepStrictEqual(
		parties.find((party) => party.id === copiedClient)?.companies,
		[{ id: currentCompany, name: "Grove Group" }],
	);
});

test("Global Search gives matching deals canonical IDs and readable references when available", async () => {
	const result = await searchRecords("lease");
	assert.ok(result && typeof result === "object" && "deals" in result);
	assert.deepStrictEqual(result.deals, [
		{ id: deal, name: "Orchard Clinic Lease", phase: null, owner: "joe" },
		{ id: copied, name: "Maple Lease", phase: null, owner: "dell" },
		{
			id: referencedDeal,
			name: "Parcel Lease",
			phase: null,
			owner: "joe",
			ref: "D-104",
		},
	]);
});

test("Global Search gives linked deals canonical IDs and readable references when available", async () => {
	assert.deepStrictEqual(await searchRecords(clinic), {
		schema_version: "search.v1",
		parties: [
			{
				id: clinic,
				kind: "company",
				name: "Orchard Clinic",
				city: null,
				lead_id: null,
				roles: ["client"],
				deals: [
					{ id: copied, name: "Maple Lease" },
					{ id: deal, name: "Orchard Clinic Lease" },
					{ id: referencedDeal, name: "Parcel Lease", ref: "D-104" },
				],
				companies: [],
			},
		],
		deals: [],
		files: [],
		emails: [],
	});
});

test("Global Search labels a lead only when it opens on Leads", async () => {
	const topResult = async (query: string) => {
		const { parties } = (await searchRecords(query)) as {
			parties: [{ id: string; roles: string[]; lead_id: string | null }];
		};
		const [party] = parties;
		return {
			id: party.id,
			lead: party.roles.includes("lead"),
			lead_id: party.lead_id,
		};
	};
	assert.deepStrictEqual(await topResult("Sample Practice"), {
		id: copiedClient,
		lead: false,
		lead_id: null,
	});
	assert.deepStrictEqual(await topResult("Orchard Lead"), {
		id: lead,
		lead: false,
		lead_id: null,
	});
	assert.deepStrictEqual(await topResult("Example Pediatric Dental"), {
		id: dental,
		lead: true,
		lead_id: id(18),
	});
});

test("Global Search matches a full email or exact domain from stored addresses", async () => {
	assert.partialDeepStrictEqual(
		await searchRecords(" OFFICE@PRACTICE.EXAMPLE "),
		{
			parties: [{ id: copiedClient }],
			deals: [],
		},
	);
	for (const domain of ["practice.example", "@PRACTICE.EXAMPLE"]) {
		assert.partialDeepStrictEqual(await searchRecords(domain), {
			parties: [{ id: person }, { id: copiedClient }],
			deals: [],
		});
	}
	assert.partialDeepStrictEqual(
		await searchRecords("nobody@practice.example"),
		{
			parties: [],
			deals: [],
		},
	);
});

test("Global Search finds stored domains with single-letter final labels without fuzzy name matches", async () => {
	for (const query of ["practice.x", "@PRACTICE.X", "name@practice.x"]) {
		assert.deepStrictEqual(await searchRecords(query), {
			schema_version: "search.v1",
			parties: [
				{
					id: person,
					kind: "person",
					name: "Orchard Contact",
					city: null,
					roles: [],
					lead_id: null,
					deals: [],
					companies: [],
				},
			],
			deals: [],
			files: [],
			emails: [],
		});
	}
});

test("Global Search finds an exact dotted name when the query has no at sign", async () => {
	assert.partialDeepStrictEqual(
		await searchRecords("EXAMPLE-COMPANY.EXAMPLE"),
		{
			parties: [{ id: domainName }],
			deals: [],
		},
	);
	assert.deepStrictEqual(await searchRecords("@example-company.example"), {
		schema_version: "search.v1",
		parties: [],
		deals: [],
		files: [],
		emails: [],
	});
});

test("Global Search offers the Clients directory only for parties with a directory record", async () => {
	assert.deepStrictEqual(await searchRecords(clientRoleOnly), {
		schema_version: "search.v1",
		parties: [
			{
				id: clientRoleOnly,
				kind: "person",
				name: "Garden Practice",
				city: null,
				roles: [],
				lead_id: null,
				deals: [],
				companies: [],
			},
		],
		deals: [],
		files: [],
		emails: [],
	});
});

test("Global Search limits matches before expanding party roles and deals", async () => {
	const { rows } = await nextTransaction(readerUrl, "read", (tx) =>
		sql<{ "QUERY PLAN": string }>`explain (analyze, costs off, timing off)
			${searchRecordsQuery(tx, "Synthetic Query Plan")}`.execute(tx),
	);
	const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
	assert.match(
		plan,
		/CTE matched_parties\s+-> {2}Limit \(actual rows=15(?:\.00)? loops=1\)/,
	);
	assert.match(
		plan,
		/CTE Scan on matched_parties p\w* \(actual rows=15(?:\.00)? loops=1\)/,
	);
	assert.match(plan, /Limit \(actual rows=0(?:\.00)? loops=15\)/);
});

test("Search finds new records and shows a copied deal's current owner", async () => {
	assert.partialDeepStrictEqual(await search("orchard"), {
		deals: [
			{
				name: "Orchard Clinic Lease",
				phase: null,
				owner: "joe",
				client_ref: clinic,
				invoiced_on: null,
				closed_on: null,
				outcome: null,
				lane: "territory",
			},
		],
		parties: [
			{ kind: "lead", ref: lead },
			{ kind: "client", ref: clinic },
			{ kind: "vendor", ref: "V-EXAMPLE" },
		],
		organizations: [{ refs: [person] }],
	});
	assert.partialDeepStrictEqual(await search(oldDeal), {
		deals: [{ owner: "dell" }],
	});
});

test("Search finds a contact with a missing middle word and sorts by relevance", async () => {
	assert.partialDeepStrictEqual(await search("Example Dental"), {
		parties: [{ ref: dentalGroup }, { ref: dental }],
	});
});

test("Headerless Search keeps the exact deal rows older Apps validate", async () => {
	const direct = await search("Parcel Lease");
	const linked = await search("Orchard Lead");
	assert.ok(direct && typeof direct === "object" && "deals" in direct);
	assert.ok(linked && typeof linked === "object" && "deals_via_link" in linked);
	const fields = {
		phase: null,
		owner: "joe",
		client_ref: clinic,
		invoiced_on: null,
		closed_on: null,
		outcome: null,
		lane: "territory",
	};
	assert.equal(Object.hasOwn(direct, "schema_version"), false);
	assert.deepStrictEqual(direct.deals, [{ name: "Parcel Lease", ...fields }]);
	assert.deepStrictEqual(linked.deals_via_link, [
		{ name: "Orchard Clinic Lease", ...fields },
	]);
});

test("Versioned relationship Search returns the deal ID and its own readable reference", async () => {
	const contract = "search-relations.v1";
	assert.partialDeepStrictEqual(await search("Parcel Lease", contract), {
		schema_version: contract,
		deals: [{ id: referencedDeal, ref: "D-104", client_ref: clinic }],
	});
	assert.partialDeepStrictEqual(await search(oldDeal, contract), {
		deals: [{ id: copied, ref: null, client_ref: clinic }],
	});
	const legacy = await search("Orchard Lead");
	assert.ok(legacy && typeof legacy === "object" && "connections" in legacy);
	assert.ok(Array.isArray(legacy.connections) && legacy.connections.length > 0);
	assert.partialDeepStrictEqual(await search("Orchard Lead", contract), {
		connections: legacy.connections,
		deals_via_link: [{ id: deal, ref: null, client_ref: clinic }],
	});
});

test("Search finds deals filed under another client through the prospect's contact link", async () => {
	const result = await search("Orchard Lead");
	assert.ok(
		result &&
			typeof result === "object" &&
			"deals" in result &&
			"deals_via_link" in result &&
			Array.isArray(result.deals_via_link),
	);
	assert.deepStrictEqual(result.deals, []);
	assert.equal(result.deals_via_link.length, 1);
	assert.partialDeepStrictEqual(result, {
		deals_via_link: [{ name: "Orchard Clinic Lease", client_ref: clinic }],
	});
});

test("Search uses copied connection refs and next IDs for new endpoints", async () => {
	assert.partialDeepStrictEqual(await search("Sample Practice"), {
		connections: [
			{ from_ref: "C-EXAMPLE", to_ref: "V-EXAMPLE" },
			{ from_ref: "C-EXAMPLE", to_ref: clinic },
		],
	});
});

test("Relationship search ranks same-party links first and deduplicates current memberships", async () => {
	const sameParty = {
		lead_name: "Sample Practice",
		client_name: "Sample Practice",
		lead_ref: "L-PRACTICE",
		client_ref: "C-EXAMPLE",
		link_basis: "same_party",
		either_merged: false,
	};
	const membership = {
		...sameParty,
		client_name: "Grove Group",
		client_ref: currentCompany,
		link_basis: "same_org",
	};
	assert.partialDeepStrictEqual(await search("C-EXAMPLE"), {
		parties: [{ ref: "C-EXAMPLE", org_name: "Grove Group" }],
		lead_client_links: [sameParty, membership],
	});
	assert.partialDeepStrictEqual(await search(currentCompany), {
		lead_client_links: [membership],
	});
});

test("Relationship search issues no relationship statements on an empty candidate set", async () => {
	const { result, queries } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextFind(tx, "qxzqvjk"),
		() => false,
	);
	assert.partialDeepStrictEqual(result, {
		parties: [],
		organizations: [],
		connections: [],
		lead_client_links: [],
		deals_via_link: [],
	});
	const relationshipQueries = queries.filter(
		({ sql }) =>
			sql.includes(" as link_basis") || sql.includes("from party_link"),
	);
	assert.equal(relationshipQueries.length, 0);
});

test("Relationship search joins lead and client links without an OR join", async (t) => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextFind(tx, copiedClient),
		({ sql }) => sql.includes(" as link_basis"),
	);
	assert.equal(result.lead_client_links.length, 2);
	const [plan] = plans;
	assert.ok(plan);
	const broadJoins = [...planNodes(plan)].filter((node) =>
		/ OR .*SubPlan/.test(node["Join Filter"] ?? ""),
	);
	t.diagnostic(
		JSON.stringify({
			broadJoinLoops: broadJoins.map((node) => node["Actual Loops"]),
			buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
		}),
	);
	assert.equal(broadJoins.length, 0);
});

test("Relationship search limits displayed roles and groups all matches for the first five names", async (t) => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextFind(tx, rankedName),
		({ sql }) => sql.includes("party_specialty"),
	);
	assert.deepEqual(
		result.parties.map(({ ref }) => ref),
		rankedLeads.slice(0, 10),
	);
	assert.deepEqual(
		result.organizations.map(({ name }) => name),
		[rankedName, ...[1, 2, 3, 4].map((n) => `${rankedName} ${n}`)],
	);
	assert.partialDeepStrictEqual(result.organizations[0], {
		refs: rankedContacts,
		role_refs: rankedLeads,
	});
	assert.partialDeepStrictEqual(result.connections, [
		{ from_ref: rankedLeads.at(-1), to_ref: "V-EXAMPLE" },
	]);
	const [plan] = plans;
	assert.ok(plan);
	const specialty = [...planNodes(plan)].filter(
		(node) => node["Relation Name"] === "party_specialty",
	);
	t.diagnostic(
		JSON.stringify({
			specialtyLoops: specialty.map((node) => node["Actual Loops"]),
			buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
		}),
	);
	assert.deepEqual(
		specialty.map((node) => node["Actual Loops"]),
		[10],
	);
});

test("Search displays specialty labels", async () => {
	assert.partialDeepStrictEqual(await search("Example Pediatric Dental"), {
		parties: [{ ref: dental, specialty: "Oral Surgery" }],
	});
});

test("Recent Activity finds next-only records and uses copied refs", async () => {
	assert.partialDeepStrictEqual(await recent("Orchard Clinic Lease"), {
		state: "completed",
		catch_up: {
			subject: { type: "deal", id: deal },
			timeline: [
				{ verb: "next_step", summary: "Send the proposal" },
				{ verb: "note", summary: "Reviewed the floor plan" },
				{ verb: "meeting", summary: "Visited the building" },
				{ verb: "email", summary: "Received the plan" },
				{ verb: "call", summary: "Discussed the site" },
			],
		},
	});
	assert.partialDeepStrictEqual(await recent("Orchard Clinic"), {
		match: { target: clinic },
		catch_up: { timeline: [{ summary: "Discussed the site" }] },
	});
	assert.partialDeepStrictEqual(await recent("Orchard Vendor"), {
		match: { target: "V-EXAMPLE" },
	});
	assert.partialDeepStrictEqual(await recent(oldDeal), {
		catch_up: { subject: { type: "deal", id: copied } },
	});
});

test("Recent Activity opens one history for a person with lead and client refs", async (t) => {
	const expectedHistory = {
		state: "completed",
		catch_up: {
			subject: { id: copiedClient },
			timeline: [
				{ summary: "Private call about the example practice" },
				{ summary: "Discussed the site" },
			],
		},
	};
	for (const [kind, target] of [
		["client", "C-EXAMPLE"],
		["lead", "L-PRACTICE"],
	] as const) {
		await t.test(`by ${kind} ref`, async () => {
			const expected = { ...expectedHistory, match: { kind, target } };
			assert.partialDeepStrictEqual(await recent(target), expected);
			assert.partialDeepStrictEqual(
				await recent("Orchard Lead", target),
				expected,
			);
		});
	}
	await t.test("by name", async () => {
		assert.partialDeepStrictEqual(
			await recent("Sample Practice"),
			expectedHistory,
		);
	});
	await t.test("by ID", async () => {
		assert.partialDeepStrictEqual(await recent(copiedClient), expectedHistory);
	});
});

test("Recent Activity asks which person to open when two people share a name", async () => {
	const query = "Example Namesake";
	assert.partialDeepStrictEqual(await recent(query), {
		state: "needs_disambiguation",
		candidate_count: 2,
		candidates: sameName.map((target) => ({ name: query, target })),
	});
});

test("Recent Activity shows the other partner's call on a person with several roles", async () => {
	const result = await recent("Sample Practice", undefined, "dell");
	assert.partialDeepStrictEqual(result, {
		state: "completed",
		catch_up: {
			subject: { id: copiedClient },
			timeline: [{ summary: "Discussed the site" }],
		},
	});
	assert.match(
		JSON.stringify(result),
		/Private call about the example practice/,
	);
});

test("Recent Activity prefers a canonical client ID to the copied lead sharing it", async () => {
	const expected = {
		state: "completed",
		match: { kind: "client", target: copiedLead },
		catch_up: { timeline: [{ summary: "Discussed the site" }] },
	};
	assert.partialDeepStrictEqual(await recent(copiedLead), expected);
	assert.partialDeepStrictEqual(
		await recent("Sample Prospect", copiedLead),
		expected,
	);
});

test("Recent Activity falls back to the query for an unknown ref", async () => {
	assert.partialDeepStrictEqual(await recent("Orchard Clinic", "C-UNKNOWN"), {
		state: "completed",
		match: { target: clinic },
	});
});

test("Recent Activity includes the stored email body as detail", async () => {
	assert.partialDeepStrictEqual(await recent("Orchard Clinic Lease"), {
		catch_up: {
			timeline: [{ verb: "email", detail: "Example body", owed: null }],
		},
	});
});

test("Recent Activity deal lookup keeps match order after a heap rewrite", async () => {
	const query = "A0000000-0000-4000-8000-000000000201";
	const ref = query.toLowerCase();
	const expectedOrder = [ref, id(103), id(104), id(105), id(101), id(102)];
	const rewrittenOrder = expectedOrder.toReversed();

	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values
			('${ref}', 'Yarrow Annex', '${joe}'),
			('${id(103)}', 'Zulu Annex', '${joe}'),
			('${id(104)}', 'Alpha ${ref}', '${joe}'),
			('${id(105)}', 'alpha ${ref}', '${joe}'),
			('${id(101)}', 'bravo ${ref}', '${joe}'),
			('${id(102)}', 'Bravo ${ref}', '${joe}'),
			('${id(106)}', 'Unrelated Annex', '${joe}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${id(105)}', '2026-01-02'), ('${id(102)}', '2026-01-02');
		insert into outside_id (source, value, deal_id) values
			('old_system', '${ref}', '${id(103)}'),
			('deal_register', '${ref}', '${id(106)}');
	`);

	const physicalOrder = async () => {
		const { rows } = await db.query<{ id: string }>(
			"select id from deal where id = any($1::uuid[]) order by ctid",
			[expectedOrder],
		);
		return rows.map(({ id }) => id);
	};
	const assertMatches = async (stage: string) => {
		const matches = await nextPartnerRead(readerUrl, "joe", (tx) =>
			matchingDealSubjects(tx, query),
		);
		assert.deepEqual(
			matches.map(({ id }) => id),
			expectedOrder,
			`Returned deal order ${stage}`,
		);
		assert.deepEqual(
			matches.map(({ exact_ref, ref }) => ({ exact_ref, ref })),
			[
				{ exact_ref: true, ref },
				{ exact_ref: true, ref },
				...expectedOrder.slice(2).map((id) => ({ exact_ref: false, ref: id })),
			],
		);
	};

	assert.deepEqual(await physicalOrder(), expectedOrder);
	await assertMatches("before the heap rewrite");

	await db.query(`
		create index deal_lookup_rewrite_order on deal
			(array_position(array['${rewrittenOrder.join("','")}']::uuid[], id));
		cluster deal using deal_lookup_rewrite_order;
		drop index deal_lookup_rewrite_order;
	`);

	assert.deepEqual(await physicalOrder(), rewrittenOrder);
	await assertMatches("after the heap rewrite");
});

test("Global Search ranks deals by exact match, open before closed/lost, then recent activity, and caps at 15", async () => {
	const exactClosed = id(301);
	const openNewer = id(302);
	const openOlder = id(303);
	const openNoActivity = id(304);
	const closedRecent = id(305);
	const lostRecent = id(306);
	const volumeDeals = Array.from({ length: 17 }, (_, n) => id(320 + n));
	const volumeOpenDeal = id(339);
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into phase (slug, label) values
			('research', 'Research'),
			('negotiation', 'Negotiation'),
			('closed', 'Closed'),
			('dead', 'Lost')
		on conflict do nothing;
		insert into deal (id, name, owner_user_id) values
			('${exactClosed}', 'Ranking Plaza', '${joe}'),
			('${openNewer}', 'Ranking Plaza West', '${joe}'),
			('${openOlder}', 'Ranking Plaza East', '${joe}'),
			('${openNoActivity}', 'Ranking Plaza Alpha', '${joe}'),
			('${closedRecent}', 'Ranking Plaza Closed', '${joe}'),
			('${lostRecent}', 'Ranking Plaza Lost', '${joe}'),
			('${volumeOpenDeal}', 'Volume Lease ZZZ', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at, reason, changed_by_job) values
			('${exactClosed}', 'closed', '2026-11-01T12:00:00Z', null, 'old_system'),
			('${openNewer}', 'negotiation', '2026-11-01T12:00:00Z', null, 'old_system'),
			('${openOlder}', 'negotiation', '2026-11-01T12:00:00Z', null, 'old_system'),
			('${openNoActivity}', 'research', '2026-11-01T12:00:00Z', null, 'old_system'),
			('${closedRecent}', 'closed', '2026-11-01T12:00:00Z', null, 'old_system'),
			('${lostRecent}', 'dead', '2026-11-01T12:00:00Z', 'Client chose another site', 'old_system');
		insert into activity (id, kind, happened_at, summary) values
			('${id(310)}', 'call', '2026-11-20T12:00:00Z', 'Newer open call'),
			('${id(311)}', 'call', '2026-11-10T12:00:00Z', 'Older open call'),
			('${id(312)}', 'call', '2026-11-25T12:00:00Z', 'Recent closed call'),
			('${id(313)}', 'call', '2026-11-24T12:00:00Z', 'Recent lost call');
		insert into activity_about (activity_id, deal_id) values
			('${id(310)}', '${openNewer}'),
			('${id(311)}', '${openOlder}'),
			('${id(312)}', '${closedRecent}'),
			('${id(313)}', '${lostRecent}');
		insert into deal (id, name, owner_user_id)
			select id, 'Volume Lease ' || lpad(n::text, 2, '0'), '${joe}'
			from unnest(array['${volumeDeals.join("','")}']::uuid[]) with ordinality as t(id, n);
		insert into deal_phase_change (deal_id, phase, happened_at, changed_by_job)
			select id, 'closed', '2026-11-01T12:00:00Z', 'old_system'
			from unnest(array['${volumeDeals.join("','")}']::uuid[]) as t(id);
	`);
	const ranked = (await searchRecords("Ranking Plaza")) as {
		deals: { id: string; name: string }[];
	};
	assert.deepEqual(
		ranked.deals.map((d) => d.id),
		[
			exactClosed,
			openNewer,
			openOlder,
			openNoActivity,
			closedRecent,
			lostRecent,
		],
	);

	const volume = (await searchRecords("Volume Lease")) as {
		deals: { id: string }[];
	};
	assert.equal(volume.deals.length, 15);
	assert.equal(volume.deals[0]?.id, volumeOpenDeal);

	const connectorLimited = await nextPartnerRead(
		readerUrl,
		"joe",
		async (tx) => {
			const {
				rows: [row],
			} = await searchRecordsQuery(tx, "Volume Lease", { limit: 3 }).execute(
				tx,
			);
			return row;
		},
	);
	assert.equal(connectorLimited?.deals.length, 3);
	assert.deepEqual(connectorLimited?.emails, []);

	const connectorExact = await nextPartnerRead(readerUrl, "joe", async (tx) => {
		const {
			rows: [row],
		} = await searchRecordsQuery(tx, openNewer, {
			limit: 5,
			exactRef: true,
		}).execute(tx);
		return row;
	});
	assert.deepEqual(
		connectorExact?.deals.map((d) => d.id),
		[openNewer],
	);
	assert.deepEqual(connectorExact?.emails, []);
});

test("Global Search matches deals by linked property address and building name", async () => {
	const propertyDeal = id(340);
	const propertyRow = id(341);
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id)
			values ('${propertyDeal}', 'Riverfront Renewal', '${joe}');
		insert into property (id, address, name)
			values ('${propertyRow}', '4500 Cedar Creek Blvd, Austin, TX 78701', 'Cedar Medical Pavilion');
		insert into deal_property (deal_id, property_id)
			values ('${propertyDeal}', '${propertyRow}');
	`);
	for (const query of ["Cedar Creek", "Austin, TX", "Cedar Medical Pavilion"]) {
		const result = (await searchRecords(query)) as {
			deals: { id: string; name: string }[];
		};
		assert.deepEqual(
			result.deals.map((d) => d.id),
			[propertyDeal],
			`query "${query}" should find deal by property`,
		);
	}
});

test("Global Search matches parties by formatted and unformatted phone numbers while ignoring short digit noise", async () => {
	const phoneParty = id(350);
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name)
			values ('${phoneParty}', 'person', 'Jordan Phone Example');
		insert into party_phone (party_id, number, label, is_primary)
			values ('${phoneParty}', '+15125550199', 'work', true);
	`);
	for (const query of [
		"(512) 555-0199",
		"555-0199",
		"5550199",
		"5125550199",
		"+1 512 555 0199",
	]) {
		const result = (await searchRecords(query)) as {
			parties: { id: string }[];
		};
		assert.deepEqual(
			result.parties.map((p) => p.id),
			[phoneParty],
			`phone query "${query}" should find party`,
		);
	}
	for (const noisy of ["55", "512", "0199 Oak St"]) {
		const result = (await searchRecords(noisy)) as {
			parties: { id: string }[];
		};
		assert.equal(
			result.parties.some((p) => p.id === phoneParty),
			false,
			`noisy query "${noisy}" should not match party by phone`,
		);
	}
});

test("Global Search returns matching deal-filed emails ordered most recent first, excludes party-only and unfiled emails, and caps at 15", async () => {
	const olderDealEmail = id(360);
	const newerDealEmail = id(361);
	const joePartyEmail = id(362);
	const unfiledEmail = id(363);
	const revokedMailboxPartyEmail = id(364);
	const extraEmails = Array.from({ length: 16 }, (_, n) => id(370 + n));
	await db.query(`
		select set_config('engine.job', 'mail_capture', true);
		insert into activity (id, kind, happened_at, summary) values
			('${olderDealEmail}', 'email', '2026-11-10T12:00:00Z', null),
			('${newerDealEmail}', 'email', '2026-11-15T12:00:00Z', null),
			('${joePartyEmail}', 'email', '2026-11-12T12:00:00Z', null),
			('${unfiledEmail}', 'email', '2026-11-16T12:00:00Z', null),
			('${revokedMailboxPartyEmail}', 'email', '2026-11-14T12:00:00Z', null);
		insert into email (activity_id, sender, subject, body, message_id) values
			('${olderDealEmail}', 'broker@example.test', 'LOI Counteroffer Round One', 'Body 1', 'loi-1@example.test'),
			('${newerDealEmail}', 'broker@example.test', 'LOI Counteroffer Round Two', 'Body 2', 'loi-2@example.test'),
			('${joePartyEmail}', 'broker@example.test', 'LOI Counteroffer Private Note', 'Body 3', 'loi-3@example.test'),
			('${unfiledEmail}', 'broker@example.test', 'LOI Counteroffer Unfiled', 'Body 4', 'loi-4@example.test'),
			('${revokedMailboxPartyEmail}', 'broker@example.test', 'LOI Counteroffer Revoked Mailbox', 'Body 5', 'loi-5@example.test');
		insert into activity_about (activity_id, deal_id) values
			('${olderDealEmail}', '${deal}'),
			('${newerDealEmail}', '${copied}');
		insert into activity_about (activity_id, party_id) values
			('${joePartyEmail}', '${clinic}'),
			('${revokedMailboxPartyEmail}', '${clinic}');
		insert into email_mailbox (activity_id, user_id) values
			('${joePartyEmail}', '${joe}'),
			('${unfiledEmail}', '${joe}');
		insert into activity (id, kind, happened_at, summary)
			select id, 'email', timestamptz '2026-10-01T12:00:00Z' + (n || ' days')::interval, null
			from unnest(array['${extraEmails.join("','")}']::uuid[]) with ordinality as t(id, n);
		insert into email (activity_id, sender, subject, body, message_id)
			select id, 'broker@example.test', 'Quarterly Rent Roll ' || n, 'Body', 'rent-roll-' || n || '@example.test'
			from unnest(array['${extraEmails.join("','")}']::uuid[]) with ordinality as t(id, n);
		insert into activity_about (activity_id, deal_id)
			select id, '${deal}'
			from unnest(array['${extraEmails.join("','")}']::uuid[]) as t(id);
	`);

	const expected = [
		{
			id: newerDealEmail,
			subject: "LOI Counteroffer Round Two",
			received_at: "2026-11-15T12:00:00.000Z",
			deal_id: copied,
			deal_name: "Maple Lease",
		},
		{
			id: olderDealEmail,
			subject: "LOI Counteroffer Round One",
			received_at: "2026-11-10T12:00:00.000Z",
			deal_id: deal,
			deal_name: "Orchard Clinic Lease",
		},
	];
	for (const partner of ["joe", "dell"] as const) {
		const result = (await searchRecords("LOI Counteroffer", partner)) as {
			emails: {
				id: string;
				subject: string;
				received_at: string | null;
				deal_id: string;
				deal_name: string;
			}[];
		};
		assert.deepStrictEqual(
			result.emails,
			expected,
			`${partner} should see only deal-filed emails`,
		);
	}

	const capped = (await searchRecords("Quarterly Rent Roll", "joe")) as {
		emails: { id: string; subject: string }[];
	};
	assert.equal(capped.emails.length, 15);
	assert.equal(capped.emails[0]?.subject, "Quarterly Rent Roll 16");
	assert.equal(capped.emails.at(-1)?.subject, "Quarterly Rent Roll 2");

	const blank = (await searchRecords("   ", "joe")) as { emails: unknown[] };
	assert.deepEqual(blank.emails, []);
});
