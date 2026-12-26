import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type {
	CalendarMeetings,
	NextCalendarCriticalDates,
} from "../shared/calendar.ts";
import type { NextDealBoard } from "../shared/deals.ts";
import type { InvoiceTracker } from "../shared/invoices.ts";
import type { OpportunityWeek } from "../shared/opportunities.ts";
import {
	claim,
	cleanup,
	client,
	db,
	deal,
	duplicate,
	env,
	foreignMail,
	issue,
	lead,
	listingAgent,
	other,
	owner,
	sameNameDeal,
	send,
	setup,
	tool,
	validateAnswer,
} from "./test-doc-mcp.ts";
import worker from "./test-worker.ts";

const date = randomUUID();
const outsideDate = randomUUID();
const lease = randomUUID();
const outsideLease = randomUUID();
const property = randomUUID();
const document = randomUUID();
const payment = randomUUID();
const paid = randomUUID();
const expected = randomUUID();
const importedInvoiceDeal = randomUUID();
const candidate = randomUUID();
const reservoir = randomUUID();
const privateDraft = randomUUID();
const signal = "Example practice registered a new location";

const solo = {
	title: "Example standalone meeting",
	start: "2030-02-02T01:00:00Z",
	end: "2030-02-02T02:00:00Z",
	key: "1111111111111111",
};
const dealMeeting = {
	title: "Example lease meeting",
	start: "2030-02-04T16:00:00Z",
	end: "2030-02-04T17:00:00Z",
	attendees: [{ email: "calendar-contact@example.test" }],
};
const leadMeeting = {
	title: "Example lead meeting",
	start: "2030-02-05T16:00:00Z",
	end: "2030-02-05T17:00:00Z",
	attendees: [{ email: "calendar-lead@example.test" }],
};

before(async () => {
	await setup();
	const snapshot = (items: unknown[]) =>
		JSON.stringify({
			schema: "carr-calendar-agenda.v1",
			observed_at: "2030-02-01T12:00:00Z",
			items,
		});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${sameNameDeal}', '${client}', 'client');
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${date}', '${deal}', 'other', '2030-02-01', 'Example date'),
			('${outsideDate}', '${deal}', 'other', '2030-03-01', 'Example later date');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		update critical_date set status = 'open' where id in ('${date}', '${outsideDate}');
		set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '10 Example Road');
		insert into document (id, name, r2_key, r2_bucket, content_type)
			values ('${document}', 'Example lease', 'example-book-lease', 'deal_documents', 'application/pdf');
		insert into lease (id, party_id, property_id) values
			('${lease}', '${client}', '${property}'), ('${outsideLease}', '${listingAgent}', '${property}');
		insert into lease_version (lease_id, version, document_id, expiration_on) values
			('${lease}', 1, '${document}', current_date + 180),
			('${outsideLease}', 1, '${document}', current_date + 190);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${other}', 1, '${owner}', 0.8);
		insert into commission (deal_id, gross) values ('${sameNameDeal}', 3000);
		insert into commission_payment (id, deal_id, amount, invoiced_on, received_on) values
			('${payment}', '${sameNameDeal}', 2200, '2026-02-01', null),
			('${paid}', '${sameNameDeal}', 700, '2026-01-01', '2026-01-02'),
			('${expected}', '${sameNameDeal}', 100, null, null);
		insert into deal (id, name, owner_user_id) values ('${importedInvoiceDeal}', 'Example Imported Invoice', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${importedInvoiceDeal}', '${client}', 'client');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${importedInvoiceDeal}', '2026-01-10');
		update party_role set estimated_lease_on = current_date + 150, lease_estimate_source = 'Example estimate'
			where party_id in ('${lead}', '${duplicate}') and role = 'lead';
		insert into candidate (id, source, source_key, source_row, name, qualification, status, promoted_party_id, estimated_lease_on, lease_estimate_source) values
			('${candidate}', 'nppes-weekly', 'example-promoted', '{}', 'Example promoted', 'Example', 'promoted', '${lead}', null, null),
			('${reservoir}', 'nppes-weekly', 'example-reservoir', '{}', 'Example reservoir', 'Example', 'unreviewed', null, current_date + 160, 'Example estimate');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			values ('${candidate}', 'nppes-weekly', 'registry_update', current_date - 1, '${signal}', 'https://registry.example.test/notice');
		insert into lead_contact_draft (id, party_id, owner_user_id, subject, body, scheduled_for, time_zone)
			values ('${privateDraft}', '${duplicate}', '${other}', 'Example private draft', 'Example private text', now(), 'America/Chicago');
		insert into party_email (party_id, address, label)
			values ('${listingAgent}', 'calendar-contact@example.test', 'work'),
				('${lead}', 'calendar-lead@example.test', 'work');
		insert into calendar_agenda (user_id, observed_at, snapshot) values
			('${owner}', '2030-02-01T12:00:00Z', '${snapshot([solo, { ...leadMeeting, title: "Example  lead meeting" }])}'),
			('${other}', '2030-02-01T12:00:00Z', '${snapshot([solo, dealMeeting, leadMeeting])}');
		commit;`);
});
after(cleanup);

const route = async <T>(slug: string, path: string) => {
	const response = await worker.request(
		`/api/engine/${path}`,
		{ headers: { Cookie: "__Host-example_session=example" } },
		{
			...env(),

			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug, display: "Example Partner" },
						csrf_token: "example",
					}),
			},
		},
	);
	assert.equal(response.status, 200);
	return response.json<T>();
};

type Cited = {
	source: string;
	ref: { kind: "deal" | "client" | "lead" | "meeting"; id: string };
	label: string;
	href: string;
};

async function read(name: string, args: object, viewer = owner) {
	const id = await claim(viewer);
	const request = send((await issue(viewer)).credential, id);
	const result = await tool(request, name, args);
	const { rows } = await db.query<{ reads: number }>(
		"select (claim_state ->> 'reads')::int as reads from doc_turn where claim_id = $1",
		[id],
	);
	assert.deepEqual(rows, [{ reads: 1 }]);
	return { result, request };
}

async function cite(request: ReturnType<typeof send>, items: Cited[]) {
	assert.ok(items.length);
	for (const { source, ref, href } of items) {
		assert.equal(source, `${ref.kind}:${ref.id}`);
		assert.match(href, /^\/(deals|clients|leads|calendar)[?/]/);
	}
	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "The list contains the recorded items.",
		sources: items.map(({ source }) => source),
	});
	assert.deepEqual(
		answer.sources.map((item) => ("ref" in item ? item.ref : undefined)),
		[...new Map(items.map(({ source, ref }) => [source, ref])).values()],
	);
}

function withoutCitation<T extends Cited>({
	ref: _ref,
	label: _label,
	href: _href,
	source: _source,
	...row
}: T) {
	return row;
}

test("Doc deal board pages the App's open and closed deals without private mail", async () => {
	const screen = await route<NextDealBoard>("joe", "deals?include=all");
	const closed = screen.closed_deals ?? [];
	const lost = screen.lost_deals ?? [];
	assert.ok(screen.deals.some(({ id }) => id === deal));
	assert.ok(closed.some(({ id }) => id === sameNameDeal));
	const { request, result } = await read("list_deals", { limit: 1 });
	assert.deepEqual(
		result.items.map(({ id }: { id: string }) => id),
		[screen.deals[0]?.id],
	);
	assert.equal(result.next_offset, 1);
	assert.equal(result.total, screen.deals.length + closed.length + lost.length);
	const next = await tool(request, "list_deals", {
		offset: result.next_offset,
	});
	assert.deepEqual(
		next.items.map(({ id }: { id: string }) => id),
		[...screen.deals, ...closed, ...lost].slice(1).map(({ id }) => id),
	);
	assert.equal(next.next_offset, null);
	await cite(request, [...result.items, ...next.items]);
	assert.ok(!JSON.stringify([result, next]).includes(foreignMail));
});

test("Doc cites the standalone meeting on its Central calendar day", async () => {
	const { request, result } = await read("list_calendar_meetings", {
		from: "2030-02-01",
		to: "2030-02-01",
	});
	assert.equal(result.total, 1);
	assert.equal(result.next_offset, null);
	assert.partialDeepStrictEqual(result.items, [
		{
			label: solo.title,
			start: "2030-02-02T01:00:00.000Z",
			owners: ["dell", "joe"],
			context_label: null,
			open_url: null,
			ref: { kind: "meeting" },
			href: "/calendar?view=list&day=2030-02-01&kind=meeting",
		},
	]);
	await cite(request, result.items);
	for (const args of [
		{ from: "2030-02-01", to: "2030-03-15" },
		{ from: "2030-02-02", to: "2030-02-01" },
		{ from: "2030-02-01", to: "2030-02-02", limit: 26 },
	])
		await tool(request, "list_calendar_meetings", args, true);
});

test("Doc pages a week of the same meetings both partners see in Calendar", async () => {
	const range = { from: "2030-02-01", to: "2030-02-07" };
	const screen = await route<CalendarMeetings>(
		"joe",
		`calendar/meetings?${new URLSearchParams(range)}`,
	);
	assert.deepEqual(
		screen.meetings.map(({ partner, items }) => [
			partner,
			items.map(({ title }) => title),
		]),
		[
			["dell", [solo.title, dealMeeting.title, leadMeeting.title]],
			["joe", [solo.title, "Example  lead meeting"]],
		],
	);
	const { request, result } = await read("list_calendar_meetings", {
		...range,
		limit: 1,
	});
	assert.equal(result.total, 3);
	assert.equal(result.next_offset, 1);
	assert.equal(result.items[0]?.label, solo.title);
	const next = await tool(request, "list_calendar_meetings", {
		...range,
		offset: result.next_offset,
	});
	assert.equal(next.next_offset, null);
	assert.partialDeepStrictEqual(next.items, [
		{
			label: dealMeeting.title,
			owners: ["dell"],
			open_url: `/deals?deal=${deal}`,
			ref: { kind: "meeting" },
			href: "/calendar?view=list&day=2030-02-04&kind=meeting",
		},
		{
			label: leadMeeting.title,
			owners: ["dell", "joe"],
			context_label: "Example Juniper",
			ref: { kind: "meeting" },
			href: "/calendar?view=list&day=2030-02-05&kind=meeting",
		},
	]);
	await cite(request, [...result.items, ...next.items]);
	const otherRead = await read("list_calendar_meetings", range, other);
	assert.deepEqual(otherRead.result.items, [...result.items, ...next.items]);
});

test("Doc critical dates match the App within an inclusive range", async () => {
	const screen = await route<NextCalendarCriticalDates>(
		"joe",
		"calendar/critical-dates",
	);
	const { request, result } = await read("list_critical_dates", {
		from: "2030-02-01",
		to: "2030-02-01",
	});
	assert.deepEqual(
		result.items.map(({ id }: { id: string }) => id),
		[date],
	);
	assert.partialDeepStrictEqual(
		result.items[0],
		screen.critical_dates.find(({ id }) => id === date),
	);
	await cite(request, result.items);
	assert.ok(!JSON.stringify(result).includes(foreignMail));
});

for (const [name, path] of [
	["list_leases_ending", "leases-ending"],
	["list_lease_decisions", "lease-decisions"],
] as const) {
	test(`Doc ${path} matches citable leases on the App and includes the other partner's shared client`, async () => {
		const rows = await route<{ lease_id: string; tenant_party_id: string }[]>(
			"joe",
			path,
		);
		assert.ok(rows.some(({ lease_id }) => lease_id === lease));
		if (path === "leases-ending")
			assert.ok(rows.some(({ lease_id }) => lease_id === outsideLease));
		const { request, result } = await read(name, {});
		assert.equal(result.items.length, 1);
		assert.deepEqual(
			result.items.map(withoutCitation),
			rows.filter(({ lease_id }) => lease_id === lease),
		);
		assert.deepEqual(result.items[0].ref, { kind: "client", id: client });
		await cite(request, result.items);
		assert.ok(!JSON.stringify(result).includes(foreignMail));
	});
}

test("Doc weekly opportunities match owned App rows and exclude the other partner's private draft", async () => {
	for (const [viewer, slug, included, excluded] of [
		[owner, "joe", lead, duplicate],
		[other, "dell", duplicate, lead],
	] as const) {
		const screen = await route<OpportunityWeek>(slug, "opportunities/week");
		assert.ok(screen.practices.some(({ id }) => id === included));
		assert.ok(screen.practices.some(({ id }) => id === reservoir));
		const { request, result } = await read(
			"list_weekly_opportunities",
			{},
			viewer,
		);
		const practices = result.items.filter(
			({ section }: { section: string }) => section === "practices",
		);
		assert.deepEqual(
			practices.map(({ id }: { id: string }) => id),
			[included],
		);
		const screenRow = screen.practices.find(({ id }) => id === included);
		assert.ok(screenRow);
		// Record insights decorate only the partner's own screen response.
		const { insight: _screenOnly, ...shared } = screenRow;
		assert.partialDeepStrictEqual(practices[0], shared);
		assert.equal("insight" in practices[0], false);
		assert.ok(!JSON.stringify(result).includes(excluded));
		assert.equal(
			JSON.stringify(result).includes(privateDraft),
			viewer === other,
		);
		await cite(request, result.items);
	}
});

test("Doc cites a weekly reply from a client with the client record link", async () => {
	const reply = randomUUID();
	await db.query(`begin; set local engine.job = 'lead_outreach';
		with sequence as (
			insert into lead_sequence (slug, name, play_category)
			values ('example-client-reply', 'Example Reply Sequence', 'expansion') returning id
		)
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id,
			recipient_email, batch_id, status, stopped_at)
		select '${reply}', id, '${client}', '${owner}', 'reply@example.test',
			gen_random_uuid(), 'stopped_reply', now() - interval '1 day' from sequence;
		commit;`);
	const week = await route<OpportunityWeek>("joe", "opportunities/week");
	assert.ok(
		week.replies.some(({ id }) => id === reply),
		JSON.stringify(week),
	);
	const { request, result } = await read("list_weekly_opportunities", {});
	const row = result.items.find(
		({ id, section }: { id?: string; section: string }) =>
			section === "replies" && id === reply,
	);
	assert.ok(row);
	assert.equal(row.href, `/clients?record=${client}`);
	const answer = await validateAnswer(request, {
		kind: "answer",
		text: "The client replied this week.",
		sources: [row.source],
	});
	assert.partialDeepStrictEqual(answer.sources, [
		{ ref: { kind: "client", id: client }, href: row.href },
	]);
	assert.ok(answer.sources[0]);
	const target = new URL(answer.sources[0].href, "https://app.example.test");
	const detail = await route<{ record: { party_id: string } }>(
		"joe",
		`clients/${target.searchParams.get("record")}`,
	);
	assert.equal(detail.record.party_id, client);
});

test("Doc reads the App opportunity brief only with a practice source from its claim", async () => {
	const screen = await route<{ brief: object }>(
		"joe",
		`opportunities/profile/${lead}`,
	);
	const { request, result } = await read("read_opportunity", {
		source: `lead:${lead}`,
	});
	assert.equal(result, null);
	const [found] = await tool(request, "find", { query: lead, kind: "lead" });
	const profile = await tool(request, "read_opportunity", {
		source: found.source,
	});
	assert.deepEqual(profile.brief, screen.brief);
	await cite(request, [profile]);
	assert.ok(!JSON.stringify(profile).includes(privateDraft));
});

test("Doc lead detail includes the recorded research and its signal source", async () => {
	const id = await claim(owner, { kind: "lead", id: lead });
	const request = send((await issue(owner)).credential, id);
	const facts = await tool(request, "read", { source: `lead:${lead}` });
	assert.partialDeepStrictEqual(facts.research.reason, {
		kind: "signal",
		source: { href: "https://registry.example.test/notice" },
	});
	assert.match(
		facts.research.reason.text,
		/Example practice registered a new location/,
	);
	await cite(request, [facts]);
});

test("Doc matches the App's unpaid invoices with and without installments", async () => {
	const screen = await route<InvoiceTracker>("joe", "invoices");
	const unpaid = screen.entries.filter(
		({ status, commission_id, invoiced_on }) =>
			status === "invoiced" || (!commission_id && invoiced_on !== null),
	);
	assert.deepEqual(
		unpaid.map(({ commission_id, deal_id }) => [deal_id, commission_id]).sort(),
		[
			[sameNameDeal, payment],
			[importedInvoiceDeal, null],
		].sort(),
	);
	const { request, result } = await read("list_unpaid_invoices", {});
	type Entry = InvoiceTracker["entries"][number];
	const items: (Entry & Cited)[] = result.items;
	const byDeal = (a: Entry, b: Entry) =>
		(a.deal_id ?? "").localeCompare(b.deal_id ?? "");
	// Only a paid installment carries the screen's receipt Undo.
	assert.deepEqual(
		items.map(withoutCitation).sort(byDeal),
		unpaid.map(({ payment_receipt_id: _, ...entry }) => entry).sort(byDeal),
	);
	for (const { deal_id, ref } of items)
		assert.deepEqual(ref, { kind: "deal", id: deal_id });
	await cite(request, items);
	assert.ok(!JSON.stringify(result).includes(foreignMail));
});
