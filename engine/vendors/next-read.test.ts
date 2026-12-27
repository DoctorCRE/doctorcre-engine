import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { z } from "zod";
import { nextPartnerRead } from "../next-connection.ts";
import { readSharedNextNetwork } from "../relationships/next-network.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { countDriverCalls } from "../test-driver-calls.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [joe, dell, lender, architect, oldVendor, closed, lost, open] = [
	id(901),
	id(902),
	id(101),
	id(102),
	id(502),
	id(201),
	id(202),
	id(203),
] as const;

const door = doorTest();
before(async () => {
	await door.setup();
	await door.db.query(`
		set search_path = next, pg_temp;
		select set_config('engine.user_id', '${joe}', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${lender}', 'company', 'Example Lender'), ('${architect}', 'person', 'Example Architect');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label, category_of) values ('vendor', 'Vendor', null), ('lender', 'Lender', 'vendor');
		insert into party_role (party_id, role, owner_user_id) values
			('${lender}', 'vendor', '${joe}'), ('${architect}', 'vendor', '${dell}');
		insert into party_role (party_id, role) values ('${lender}', 'lender');
		insert into outside_id (source, value, party_id) values
			('old_system', '${oldVendor}', '${architect}'), ('old_system_ref', 'V-102', '${architect}');

		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead'), ('negotiation', 'Negotiating');
		insert into deal (id, name, owner_user_id, created_at) values
			('${closed}', 'Example Closed Deal', '${joe}', now() - interval '2 years'),
			('${lost}', 'Example Lost Deal', '${joe}', now() - interval '2 years'),
			('${open}', 'Example Open Deal', '${joe}', now() - interval '2 years');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${closed}', now() - interval '1 day', 'closed', null),
			('${lost}', now() - interval '1 day', 'dead', 'Example lost'),
			('${open}', now(), 'negotiation', null);
		insert into deal_party (deal_id, party_id, role, created_at)
		select id, '${lender}', 'lender', now() - interval '1 week' from deal;
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, deal_id, note) values
			('${lender}', 'vendor', '${architect}', current_date - 1, '${open}', 'Example referral'),
			('${architect}', 'vendor', '${lender}', null, '${open}', 'Example undated referral');

		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${id(103)}', 'company', 'Example Client', 'referral');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${id(103)}', 'client');
		insert into deal_party (deal_id, party_id, role) values ('${open}', '${id(103)}', 'client');
		insert into space_need (deal_id, name, must_haves, vendor_id, source_ref, source_revision, applicability, created_at) values
			('${open}', 'Client requirement', 'Example accessible suite', '${architect}', 'Example approval', 'v2', 'First office', '2026-10-02'),
			('${closed}', 'Example expansion', null, '${architect}', 'Example memo', 'v1', 'Second office', '2026-10-01'),
			('${open}', 'Example need for another vendor', null, '${lender}', 'Example memo', 'v1', 'First office', '2026-10-01'),
			('${open}', 'Example ordinary search', null, null, null, null, null, '2026-10-01');

		insert into activity (id, kind, happened_at, summary) values
			('${id(601)}', 'call', now() - interval '2 days', 'Example call'),
			('${id(602)}', 'note', now() - interval '1 day', 'Example call prep'),
			('${id(603)}', 'note', now() - interval '1 day', 'Example lender note'),
			(md5('old_system:vendor:${oldVendor}:intro_notes')::uuid, 'note',
				now() - interval '2 days', 'Example copied intro');
		insert into activity_about (activity_id, party_id) values
			('${id(601)}', '${lender}'), ('${id(602)}', '${architect}'), ('${id(603)}', '${lender}'),
			(md5('old_system:vendor:${oldVendor}:intro_notes')::uuid, '${architect}');

		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
		set constraints all immediate;
		alter table deal_party disable trigger stamp_change;
		insert into deal_party (deal_id, party_id, role, created_at, changed_at, changed_by_user_id)
		values ('${open}', '${architect}', 'vendor', now(), now(), '${joe}');
		alter table deal_party enable trigger stamp_change;
	`);
});
after(() => door.cleanup());

const get = (path: string, user = "joe") =>
	door.request({ user }, `vendors${path}`, { method: "GET" });

test("vendor counts and the network credit each distinct referred deal to its source", async () => {
	const referrer = id(105);
	await door.db.query(`
		begin;
		select set_config('engine.user_id', '${joe}', true);
		insert into party (id, kind, name, how_found, referred_by_party_id) values
			('${id(104)}', 'company', 'Example Closed Client', 'referral', '${lender}'),
			('${referrer}', 'person', 'Example Non-vendor Referrer', 'referral', null),
			('${id(106)}', 'company', 'Example Lost Client', 'referral', '${referrer}');
		update party set referred_by_party_id = '${lender}' where id = '${id(103)}';
		insert into party_role (party_id, role) values
			('${id(104)}', 'client'), ('${id(106)}', 'client'), ('${referrer}', 'client');
		insert into deal_party (deal_id, party_id, role) values
			('${closed}', '${id(104)}', 'client'), ('${lost}', '${id(106)}', 'client');
		insert into deal_origin (deal_id, kind, client_party_id, source_party_id) values
			('${open}', 'referred', '${id(103)}', '${lender}'),
			('${closed}', 'referred', '${id(104)}', '${lender}'),
			('${lost}', 'referred', '${id(106)}', '${referrer}');
		commit;
	`);
	try {
		assert.partialDeepStrictEqual(await drawer(lender), {
			relationship: { deals_referred: 2 },
		});
		assert.deepEqual(
			(
				await door.db.query(
					"select deals_it_introduced from vendor_track_record where party_id = $1",
					[lender],
				)
			).rows,
			[{ deals_it_introduced: "2" }],
		);
		const graph = await nextPartnerRead(
			door.readerUrl,
			"joe",
			readSharedNextNetwork,
		);
		for (const [id, deals, won, lost] of [
			[lender, 2, 1, 0],
			[referrer, 1, 0, 1],
		] as const) {
			const node_id = `party:${id}`;
			assert.partialDeepStrictEqual(
				graph.referrals.find((row) => row.node_id === node_id),
				{ node_id, deals, won, lost },
			);
			assert.ok(graph.nodes.some((row) => row.id === node_id));
		}
	} finally {
		await door.db.query(`
			begin;
			select set_config('engine.user_id', '${joe}', true);
			delete from deal_origin;
			delete from deal_party where party_id in ('${id(104)}', '${id(106)}');
			update party set referred_by_party_id = null where id = '${id(103)}';
			delete from party_role where party_id in ('${id(104)}', '${id(106)}', '${referrer}');
			delete from party where id in ('${id(104)}', '${id(106)}', '${referrer}');
			commit;
		`);
	}
});

async function list(query: string) {
	const response = await get(`?contract=vendor-directory.v1&${query}`);
	assert.equal(response.status, 200);
	return response.json();
}

async function drawer(ref: string, contract = "vendor-directory.v2") {
	const response = await get(`/${ref}?contract=${contract}`);
	assert.equal(response.status, 200, ref);
	const body = await response.json();
	assert.ok(body && typeof body === "object" && "record" in body);
	return body.record;
}

test("vendor lists keep two vendors, current owners, refs, and live counts", async () => {
	const listed = await list("q=Example");
	assert.ok(listed && typeof listed === "object" && "rows" in listed);
	assert.ok(Array.isArray(listed.rows));
	for (const row of listed.rows) {
		assert.ok(row && typeof row === "object");
		assert.equal("recorded_disposition_workable" in row, false);
	}
	assert.partialDeepStrictEqual(listed, {
		total: 2,
		rows: [
			{
				id: architect,
				ref: "V-102",
				owner_label: "Example Dell",
				owned_by_viewer: false,
			},
			{
				id: lender,
				ref: lender,
				owner_label: "Example Joe",
				owned_by_viewer: true,
				relationship: {
					coverage_verified_at: null,
					override: null,
					deals_worked: 3,
					deals_referred: 0,
					won: 1,
					lost: 1,
					win_rate: 0.5,
					last_contact_note: "Example call",
				},
			},
		],
	});
});

test("copied vendors open directly by UUID or typed ref", async () => {
	for (const [ref, expectedId] of [
		[oldVendor, oldVendor],
		[architect, architect],
		["V-102", architect],
	] as const) {
		assert.partialDeepStrictEqual(await drawer(ref), {
			id: expectedId,
			party_id: architect,
			ref: "V-102",
			owner_label: "Example Dell",
		});
	}
});

test("v2 vendor drawers keep the record shape older App bundles read", async () => {
	const record = await drawer("V-102");
	assert.ok(
		record && typeof record === "object" && !("client_needs" in record),
	);
});

test("a v3 vendor drawer reads only its approved client needs, including through an old ref", async () => {
	const record = await drawer("V-102", "vendor-directory.v3");
	assert.ok(record && typeof record === "object" && "client_needs" in record);
	assert.deepEqual(record.client_needs, [
		{
			client_name: "Example Client",
			deal_name: "Example Open Deal",
			description: "Example accessible suite",
			applicability: "First office",
			source_ref: "Example approval",
			source_revision: "v2",
		},
		{
			client_name: null,
			deal_name: "Example Closed Deal",
			description: "Example expansion",
			applicability: "Second office",
			source_ref: "Example memo",
			source_revision: "v1",
		},
	]);
	const { client_needs: _, ...detail } = record;
	assert.deepEqual(detail, await drawer("V-102"));
});

test("a long-running deal only gives credit from when the vendor joins", async () => {
	const {
		rows: [expected],
	} = await door.db.query<{ joined: string }>(
		"select to_jsonb(created_at at time zone 'UTC')#>>'{}' as joined from deal_party where party_id = $1 and deal_id = $2",
		[lender, closed],
	);
	assert.ok(expected);
	assert.partialDeepStrictEqual(await drawer(lender), {
		id: lender,
		relationship: {
			computed_tier: "Trial",
			first_worked_at: `${expected.joined}+00:00`,
		},
	});
});

test("a phase move does not replace the date of the vendor's last deal", async () => {
	const {
		rows: [expected],
	} = await door.db.query<{ introduced_on: string }>(
		"select introduced_on::text from introduction where vendor_id = $1",
		[lender],
	);
	assert.ok(expected);
	assert.partialDeepStrictEqual(await list("sort=last_deal_desc"), {
		rows: [
			{ id: lender, last_deal_at: `${expected.introduced_on}T00:00:00+00:00` },
			{ id: architect },
		],
	});
});

test("copied vendor work counts with unknown dates and an unconfirmed referral earns no credit", async () => {
	assert.partialDeepStrictEqual(await list("q=V-102"), {
		rows: [
			{
				id: architect,
				last_deal_at: null,
				relationship: {
					first_worked_at: null,
					deals_worked: 1,
					deals_referred: 0,
				},
			},
		],
	});
});

test("filed vendor notes appear alongside copied intro notes once and stay in Conversations", async () => {
	const secondAlias = id(503);
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into outside_id (source, value, party_id) values ('old_system', '${secondAlias}', '${architect}');
		insert into activity (id, kind, happened_at, summary) values
			(md5('old_system:vendor:${secondAlias}:intro_notes')::uuid, 'note',
				now() - interval '3 days', 'Example older intro');
		commit;`);
	assert.partialDeepStrictEqual(await drawer(oldVendor), {
		intro_notes:
			"Example older intro\n\nExample copied intro\n\nExample call prep",
		relationship: {
			recent_entries: [{ id: id(602), summary: "Example call prep" }],
		},
	});
	assert.partialDeepStrictEqual(await drawer(lender), {
		intro_notes: "Example lender note",
		relationship: {
			recent_entries: [{ id: id(603), summary: "Example lender note" }],
		},
	});
});

test("a vendor's details show the ruling and owner of its vendor role, not of its category", async () => {
	const builder = id(104);
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug, label, category_of) values ('contractor', 'Contractor', 'vendor');
		insert into party (id, kind, name) values ('${builder}', 'person', 'Made-up Builder');
		insert into party_role (party_id, role) values ('${builder}', 'contractor');
		insert into party_role (party_id, role, disposition, disposition_reason, owner_user_id)
			values ('${builder}', 'vendor', 'avoid', 'Made-up reason', '${dell}');
		insert into outside_id (source, value, party_id) values ('old_system', '${builder}', '${builder}');
		commit;`);
	const record = await drawer(builder);
	assert.ok(record && typeof record === "object");
	assert.equal("recorded_disposition_workable" in record, false);
	assert.partialDeepStrictEqual(record, {
		recorded_category: "contractor",
		recorded_disposition: "avoid",
		recorded_disposition_label: "Avoid",
		owner_label: "Example Dell",
	});
});

type Counts = { count: number; quiet: number };
async function summary(owner: string) {
	const response = await door.request(
		{ user: "joe" },
		`vendors/summary?owner=${owner}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	return (await response.json()) as {
		all: Counts;
		no_category: Counts;
		categories: ({ slug: string } & Counts)[];
	};
}

async function summaryQuiet(owner: string, category?: string) {
	const body = await summary(owner);
	return category === undefined
		? body.all.quiet
		: body.categories.find((c) => c.slug === category)?.quiet;
}

test("the vendor list narrows to the vendors Quiet follow-ups proposes", async () => {
	const [quietLender, quietOther] = [id(105), id(106)];
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${quietLender}', 'person', 'Made-up Quiet Lender'), ('${quietOther}', 'person', 'Made-up Quiet Vendor');
		insert into party_role (party_id, role, owner_user_id, created_at) values
			('${quietLender}', 'vendor', '${joe}', now() - interval '200 days'),
			('${quietOther}', 'vendor', '${joe}', now() - interval '200 days');
		insert into party_role (party_id, role) values ('${quietLender}', 'lender');
		commit;`);
	assert.partialDeepStrictEqual(await list("quiet=true&category=lender"), {
		query: { quiet: true },
		total: 1,
		rows: [{ id: quietLender }],
	});
	for (const [query, owner, category] of [
		["quiet=true", "all", undefined],
		["quiet=true&category=lender", "all", "lender"],
		["quiet=true&owner=joe", "joe", undefined],
		["quiet=true&owner=dell", "dell", undefined],
	] as const) {
		const { total } = (await list(query)) as { total: number };
		assert.equal(total, await summaryQuiet(owner, category), query);
	}
	assert.equal(((await list("quiet=true")) as { total: number }).total, 2);
	const { query } = (await list("q=Made-up")) as { query: object };
	assert.equal("quiet" in query, false);
});

test("the vendor list narrows to the vendors the No category tile counts", async () => {
	const uncategorized = (await list("no_category=true")) as {
		query: object;
		rows: { id: string }[];
		total: number;
	};
	assert.partialDeepStrictEqual(uncategorized.query, { no_category: true });
	assert.ok(uncategorized.total > 0);
	assert.equal(
		uncategorized.rows.some((row) => row.id === lender),
		false,
	);
	assert.ok(uncategorized.rows.some((row) => row.id === architect));
	for (const owner of ["all", "joe", "dell"]) {
		const { total } = (await list(`no_category=true&owner=${owner}`)) as {
			total: number;
		};
		assert.equal(total, (await summary(owner)).no_category.count, owner);
	}
	const refused = await get("?no_category=true&category=lender");
	assert.equal(refused.status, 400);
	const { query } = (await list("q=Example")) as { query: object };
	assert.equal("no_category" in query, false);
});

test("a category answers all its vendors in relationship order, with their categories and quiet days", async () => {
	const [core, building, unrated, parked, avoided] = [
		301, 302, 303, 304, 305,
	].map(id);
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug, label, category_of) values
			('surveyor', 'Surveyor', 'vendor'), ('appraiser', 'Appraiser', 'vendor');
		insert into party (id, kind, name)
			select id, 'person', 'Made-up Filler ' || n from (
				select n, ('00000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid id
				from generate_series(1, 30) n) f;
		insert into party_role (party_id, role, relationship_level)
			select id, role, case role when 'vendor' then 2 end
			from party, unnest(array['vendor', 'surveyor']) role where name like 'Made-up Filler %';
		insert into party (id, kind, name) values
			('${core}', 'person', 'Made-up Zed Core'), ('${building}', 'person', 'Made-up Building'),
			('${unrated}', 'person', 'Made-up Unrated'), ('${parked}', 'person', 'Made-up Parked'),
			('${avoided}', 'person', 'Made-up Avoided');
		insert into party_role (party_id, role, relationship_level, disposition, disposition_reason, created_at) values
			('${core}', 'vendor', 3, null, null, now()),
			('${building}', 'vendor', 1, null, null,
				((now() at time zone 'America/Chicago')::date - 120 + time '12:00') at time zone 'America/Chicago'),
			('${unrated}', 'vendor', null, null, null, now()),
			('${parked}', 'vendor', 3, 'parked', 'Made-up reason', now()),
			('${avoided}', 'vendor', 3, 'avoid', 'Made-up reason', now());
		insert into party_role (party_id, role)
			select id, 'surveyor' from party where id in ('${core}', '${building}', '${unrated}', '${parked}', '${avoided}');
		insert into party_role (party_id, role) values ('${core}', 'appraiser');
		commit;`);
	const listed = (await list("category=surveyor")) as {
		query: { sort: string };
		total: number;
		page_count: number;
		rows: {
			id: string;
			categories: object[];
			quiet: boolean;
			quiet_days: number | null;
		}[];
	};
	assert.equal(listed.query.sort, "relationship");
	assert.equal(listed.total, 35);
	assert.equal(listed.rows.length, 35);
	assert.equal(listed.page_count, 1);
	const named = listed.rows.filter((row) =>
		[core, building, unrated, parked, avoided].includes(row.id),
	);
	assert.deepEqual(
		named.map((row) => row.id),
		[core, building, unrated, parked, avoided],
	);
	assert.equal(listed.rows.at(-1)?.id, avoided);
	assert.partialDeepStrictEqual(named, [
		{
			categories: [
				{ slug: "appraiser", label: "Appraiser" },
				{ slug: "surveyor", label: "Surveyor" },
			],
			quiet: false,
			quiet_days: null,
		},
		{ categories: [{ slug: "surveyor" }], quiet: true, quiet_days: 120 },
	]);
	const paged = (await list("owner=all")) as {
		rows: object[];
		page_count: number;
	};
	assert.equal(paged.rows.length, 25);
	assert.ok(paged.page_count > 1);
});

test("the vendor list and drawer expose the same exact revision before and after a category write", async (t) => {
	const revision = (row: unknown) => {
		assert.ok(isArguments(row) && typeof row.revision === "string");
		return row.revision;
	};
	const listedRevision = async () => {
		const listed = await list("q=Example Architect");
		assert.ok(isArguments(listed) && Array.isArray(listed.rows));
		return revision(
			listed.rows.find((row) => isArguments(row) && row.id === architect),
		);
	};
	const before = await listedRevision();
	assert.equal(revision(await drawer(oldVendor)), before);
	const [status] = await door.save({ user: "dell" }, `vendors/${architect}`, {
		idempotency_key: crypto.randomUUID(),
		categories: { from: [], to: ["lender"] },
	});
	assert.equal(status, 200);
	t.after(async () => {
		const [status] = await door.save({ user: "dell" }, `vendors/${architect}`, {
			idempotency_key: crypto.randomUUID(),
			categories: { from: ["lender"], to: [] },
		});
		assert.equal(status, 200);
	});
	const after = await listedRevision();
	assert.notEqual(after, before);
	assert.equal(revision(await drawer(architect)), after);
});

test("vendor lists and drawers read each partner's ownership without a second viewer lookup", async (t) => {
	const reads = [
		["joe", "?contract=vendor-directory.v1&q=Example"],
		["dell", "?contract=vendor-directory.v1&q=Example"],
		["joe", "?contract=vendor-directory.v1&scope=mine"],
		["dell", "?contract=vendor-directory.v1&scope=mine"],
		["joe", `/${lender}?contract=vendor-directory.v2`],
		["dell", `/${lender}?contract=vendor-directory.v2`],
		["dell", "/V-102?contract=vendor-directory.v3"],
		["dell", "/V-102?contract=vendor-directory.v3&cross_roles=true"],
		["joe", `/${id(599)}?contract=vendor-directory.v2`],
	] as const;
	const answers = [];
	for (const [user, path] of reads) {
		const { result, calls } = await countDriverCalls(t, door.readerUrl, () =>
			get(path, user),
		);
		const body: unknown = await result.json();
		assert.ok(body && typeof body === "object");
		const owned = (row: unknown) =>
			row && typeof row === "object" && "owned_by_viewer" in row
				? [row.owned_by_viewer]
				: [];
		answers.push({
			status: result.status,
			calls,
			owned:
				"rows" in body && Array.isArray(body.rows)
					? body.rows.flatMap(owned)
					: "record" in body
						? owned(body.record)
						: body,
		});
	}
	const found = (calls: number, ...owned: boolean[]) => ({
		status: 200,
		calls,
		owned,
	});
	assert.deepEqual(answers, [
		found(8, false, true),
		found(8, true, false),
		found(8, true, true, true),
		found(8, true, true),
		found(8, true),
		found(8, false),
		found(8, true),
		found(8, true),
		{ status: 404, calls: 6, owned: { error: "RECORD_NOT_FOUND" } },
	]);
});

test("Vendor detail reports also_client only when cross_roles=true, requiring both client role and client row", async () => {
	const dual = id(401);
	const mergedOld = id(402);
	const roleOnly = id(403);
	const vendorOnly = id(404);
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name, how_found) values
			('${dual}', 'company', 'Example Dual Vendor Client', 'referral'),
			('${roleOnly}', 'company', 'Example Client Role Without Row', 'referral'),
			('${vendorOnly}', 'company', 'Example Vendor Only', 'referral');
		insert into party_role (party_id, role, owner_user_id) values
			('${dual}', 'vendor', '${joe}'),
			('${roleOnly}', 'vendor', '${joe}'),
			('${vendorOnly}', 'vendor', '${joe}');
		insert into party_role (party_id, role) values
			('${dual}', 'client'),
			('${roleOnly}', 'client');
		insert into client (party_id, owner_user_id) values ('${dual}', '${joe}');
		insert into merged_party (id, survivor_id) values ('${mergedOld}', '${dual}');
		commit;`);

	const legacyV3 = await drawer(dual, "vendor-directory.v3");
	assert.ok(legacyV3 && typeof legacyV3 === "object");
	assert.equal("also_client" in legacyV3, false);

	const getCross = async (ref: string) => {
		const res = await get(
			`/${ref}?contract=vendor-directory.v3&cross_roles=true`,
		);
		assert.equal(res.status, 200, `${ref}: ${await res.clone().text()}`);
		return (
			(await res.json()) as {
				record: { party_id: string; also_client?: boolean };
			}
		).record;
	};

	const dualDirect = await getCross(dual);
	assert.equal(dualDirect.party_id, dual);
	assert.equal(dualDirect.also_client, true);

	const dualMerged = await getCross(mergedOld);
	assert.equal(dualMerged.party_id, dual);
	assert.equal(dualMerged.also_client, true);

	assert.equal((await getCross(roleOnly)).also_client, false);
	assert.equal((await getCross(vendorOnly)).also_client, false);
});

test("vendor touches require a unique address and mail in the viewer's mailbox", async () => {
	const [vendor, shared, other, inbound, outbound, ambiguous, privateMail] = [
		id(801),
		id(802),
		id(803),
		id(811),
		id(812),
		id(813),
		id(814),
	] as const;
	const unlinkedMail = id(815);
	await door.db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${vendor}', 'person', 'Example Mail Vendor'),
			('${shared}', 'person', 'Example Shared Address Vendor'),
			('${other}', 'person', 'Example Contact');
		insert into party_role (party_id, role, created_at) values
			('${vendor}', 'vendor', '2025-01-01'), ('${shared}', 'vendor', '2025-01-01');
		insert into party_email (party_id, address, label) values
			('${vendor}', 'vendor@example.test', 'work'),
			('${shared}', 'shared@example.test', 'work'),
			('${other}', 'shared@example.test', 'work');
		select set_config('engine.job', 'mail_capture', true);
		insert into activity (id, kind, happened_at, from_party_id) values
			('${inbound}', 'email', '2026-02-01T16:00:00Z', null),
			('${outbound}', 'email', '2026-02-03T02:00:00Z', '${joe}'),
			('${ambiguous}', 'email', '2026-02-04T16:00:00Z', null),
			('${privateMail}', 'email', '2026-02-05T16:00:00Z', '${dell}'),
			('${unlinkedMail}', 'email', '2026-02-06T16:00:00Z', '${dell}');
		insert into email (activity_id, sender, subject, body, imported) values
			('${inbound}', 'vendor@example.test', 'Example inbound', 'Example body', true),
			('${outbound}', 'partner@example.test', 'Example outbound', 'Example body', true),
			('${ambiguous}', 'shared@example.test', 'Example shared', 'Example body', true),
			('${privateMail}', 'other-partner@example.test', 'Example private', 'Example body', true),
			('${unlinkedMail}', 'other-partner@example.test', 'Example unlinked', 'Example body', true);
		insert into email_recipient (activity_id, position, address, kind) values
			('${outbound}', 0, 'primary-recipient@example.test', 'to'),
			('${outbound}', 1, 'vendor@example.test', 'cc'),
			('${outbound}', 2, 'vendor@example.test', 'cc'),
			('${outbound}', 3, 'shared@example.test', 'cc'),
			('${privateMail}', 0, 'vendor@example.test', 'to'),
			('${unlinkedMail}', 0, 'vendor@example.test', 'to');
		insert into email_mailbox (activity_id, user_id) values
			('${inbound}', '${joe}'), ('${outbound}', '${joe}'),
			('${ambiguous}', '${joe}'), ('${privateMail}', '${dell}'),
			('${unlinkedMail}', '${dell}');
		commit;
		begin; select set_config('engine.job', 'mail_capture', true);
		delete from email_mailbox where activity_id = '${unlinkedMail}';
		commit;`);

	const record = await drawer(vendor);
	assert.partialDeepStrictEqual(record, {
		last_touch: "2026-02-02",
		relationship: {
			last_contacted_at: "2026-02-03T02:00:00+00:00",
			last_contact_note: "Example outbound",
			recent_entries: [
				{ id: outbound, summary: "Example outbound" },
				{ id: inbound, summary: "Example inbound" },
			],
		},
	});
	assert.ok(isArguments(record) && isArguments(record.relationship));
	assert.ok(Array.isArray(record.relationship.recent_entries));
	assert.equal(record.relationship.recent_entries.length, 2);
	const sharedRecord = await drawer(shared);
	assert.partialDeepStrictEqual(sharedRecord, {
		last_touch: null,
		relationship: { last_contacted_at: null },
	});
	assert.ok(
		isArguments(sharedRecord) && isArguments(sharedRecord.relationship),
	);
	assert.deepEqual(sharedRecord.relationship.recent_entries, []);
	const quiet = await list(`q=${vendor}&quiet=true`);
	const withoutTouch = await list(`q=${shared}&quiet=true`);
	assert.partialDeepStrictEqual(quiet, {
		rows: [{ id: vendor, quiet: true, last_touch: "2026-02-02" }],
	});
	assert.partialDeepStrictEqual(withoutTouch, {
		rows: [{ id: shared, quiet: true }],
	});
	assert.ok(isArguments(quiet) && isArguments(withoutTouch));
	assert.ok(Array.isArray(quiet.rows) && Array.isArray(withoutTouch.rows));
	const [quietRow]: unknown[] = quiet.rows;
	const [withoutTouchRow]: unknown[] = withoutTouch.rows;
	assert.ok(isArguments(quietRow) && isArguments(withoutTouchRow));
	assert.equal(typeof quietRow.quiet_days, "number");
	assert.equal(quietRow.quiet_days, withoutTouchRow.quiet_days);
	const plain = await get(`?q=${vendor}`);
	assert.equal(plain.status, 200);
	assert.partialDeepStrictEqual(await plain.json(), {
		rows: [{ id: vendor, last_touch: "2026-02-02" }],
	});

	for (const [email, subject] of [
		[inbound, "Example inbound"],
		[outbound, "Example outbound"],
	] as const) {
		const thread = await get(`/${vendor}/emails/${email}`);
		assert.equal(thread.status, 200);
		assert.partialDeepStrictEqual(await thread.json(), {
			subject,
			thread: [{ activity_id: email }],
		});
	}
	assert.equal((await get(`/${shared}/emails/${outbound}`)).status, 404);
	assert.equal((await get(`/${shared}/emails/${ambiguous}`)).status, 404);
	assert.equal((await get(`/${vendor}/emails/${unlinkedMail}`)).status, 404);
	assert.equal(
		(await get(`/${vendor}/emails/${outbound}`, "dell")).status,
		404,
	);
});

test("vendor conversation pages keep real threads whole and retain the readable imported copy", async () => {
	const vendor = id(350);
	const [original, copy, reply, unrelated, privateMail] = [
		351, 352, 353, 354, 355,
	].map(id);
	await door.db.query(`
		begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${vendor}', 'person', 'Example History Vendor');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into activity (id, kind, happened_at, from_party_id) values
			('${original}', 'email', '2026-09-03 13:00Z', '${vendor}'),
			('${copy}', 'email', '2026-09-03 13:00Z', '${vendor}'),
			('${reply}', 'email', '2026-09-04 13:00Z', '${joe}'),
			('${unrelated}', 'email', '2026-09-03 13:00Z', '${vendor}'),
			('${privateMail}', 'email', '2026-09-04 14:00Z', '${dell}');
		insert into activity_about (activity_id, party_id) select id, '${vendor}' from activity where id in ('${original}', '${copy}', '${reply}', '${unrelated}', '${privateMail}');
		select set_config('engine.job', 'mail_capture', true);
		insert into email (activity_id, sender, subject, body, conversation_id, message_id, imported) values
			('${original}', 'fixture@example.test', 'Example subject', '', 'example-thread', '<example-original@example.test>', false),
			('${copy}', 'fixture@example.test', 'Example subject', 'Readable copy', null, null, true),
			('${reply}', 'partner@example.test', 'Example subject', 'Reply text', 'example-thread', '<example-reply@example.test>', false),
			('${unrelated}', 'another@example.test', 'Example subject', 'Unrelated text', 'other-thread', '<example-other@example.test>', false),
			('${privateMail}', 'private@example.test', 'Filed private subject', 'Private body', 'example-thread', '<example-private@example.test>', false);
		insert into email_mailbox (activity_id, user_id) values
			('${original}', '${joe}'), ('${copy}', '${joe}'), ('${reply}', '${joe}'),
			('${unrelated}', '${joe}'), ('${privateMail}', '${dell}');
		select set_config('engine.job', 'old_system', true);
		insert into activity (kind, happened_at, from_party_id, summary)
			select 'note', '2026-09-01T13:00:00Z'::timestamptz - n * interval '1 day', '${vendor}', 'Example note ' || n
			from generate_series(1, 20) n;
		commit;
	`);
	const read = async (page: number) => {
		const response = await get(
			`/${vendor}?contract=vendor-directory.v2&history_page=${page}`,
		);
		assert.equal(response.status, 200);
		return z
			.object({
				record: z.object({
					conversation_history: z.object({
						groups: z.array(
							z.object({
								entries: z.array(
									z.object({
										id: z.string(),
										summary: z.string(),
										sender: z.string().nullable(),
										direction: z.string().nullable(),
									}),
								),
							}),
						),
						next_page: z.number().nullable(),
					}),
				}),
			})
			.parse(await response.json()).record.conversation_history;
	};
	const first = await read(1);
	assert.equal(first.groups.length, 20);
	assert.equal(first.next_page, 2);
	assert.partialDeepStrictEqual(first.groups.slice(0, 3), [
		{ entries: [{ id: privateMail, sender: null, direction: null }] },
		{
			entries: [
				{ id: reply, sender: "partner@example.test", direction: "Sent" },
			],
		},
		{
			entries: [
				{
					id: unrelated,
					sender: "another@example.test",
					direction: "Received",
				},
			],
		},
	]);
	assert.deepEqual(
		first.groups[1]?.entries.map((entry) => entry.id),
		[reply, copy],
	);
	const thread = await get(`/${vendor}/emails/${copy}`);
	assert.equal(thread.status, 200);
	assert.match(await thread.text(), /Readable copy/);
	const inaccessible = await get(`/${vendor}/emails/${privateMail}`);
	assert.equal(inaccessible.status, 200);
	assert.doesNotMatch(await inaccessible.text(), /Private body/);
	const second = await read(2);
	assert.deepEqual(
		second.groups.map((group) => group.entries[0]?.summary),
		["Example note 18", "Example note 19", "Example note 20"],
	);
	assert.equal(second.next_page, null);
	assert.equal((await get(`/${vendor}?history_page=-1`)).status, 400);
});
