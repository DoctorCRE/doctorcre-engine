import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readNextDealDetail } from "./next-detail.ts";
import { planVersionOf, stepsOf } from "./plan-read.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const dealWithDate = id(10);
const dealWithoutDate = id(11);
const dealWithSteps = id(12);

let expectedPlanVersion = 0;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('pending', 'Prospective Client') on conflict do nothing;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, kind, owner_user_id) values
			('${dealWithDate}', 'Example Deal With Plan Date', 'lease', '${joe}'),
			('${dealWithoutDate}', 'Example Deal Without Plan Date', 'lease', '${joe}'),
			('${dealWithSteps}', 'Example Deal With Open Steps', 'lease', '${joe}');
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_job, source_event_id) values
			('${dealWithDate}', 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', '${id(20)}'),
			('${dealWithoutDate}', 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', null);
		alter table deal_phase_change enable trigger stamp_change;
		insert into deal (id, name, kind, owner_user_id)
		select ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid,
			'Example Unrelated Deal ' || n, 'lease', '${dell}'
		from generate_series(1, 200) n;
		insert into deal_plan_date (deal_id, todo, target_on)
		select id, 'representation', '2026-06-01'
		from deal where name like 'Example Unrelated Deal %';
		insert into deal_plan_date (deal_id, todo, target_on)
		values ('${dealWithDate}', 'representation', '2026-06-01');
		insert into next_step (deal_id, owner_party_id, what, item_title, source_ref)
		select '${dealWithSteps}', '${joe}', 'Example open item ' || n, 'Review item ' || n, 'example:item-' || n
		from generate_series(1, 6) n;
		insert into next_step (deal_id, owner_party_id, what)
		select id, '${dell}', 'Example unrelated step'
		from deal where name like 'Example Unrelated Deal %';
		commit;
		analyze;`);
	const { rows } = await db.query<{ id: string }>(
		`select max(id)::text as id from change where table_name = 'deal_plan_date'
			and record = jsonb_build_object('deal_id', $1::uuid, 'todo', 'representation')`,
		[dealWithDate],
	);
	expectedPlanVersion = Number(rows[0]?.id ?? 0);
	assert.ok(expectedPlanVersion > 0);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("the deal plan and changes date a copied Prospective Client move and omit the seed date", async () => {
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const read = async (deal: string) => {
				const detail = await readNextDealDetail(tx, deal);
				assert.ok("plan" in detail);
				return {
					from_on: detail.plan.phases.find(({ phase }) => phase === "pending")
						?.from_on,
					moves: detail.events.filter(({ verb }) => verb === "move-phase"),
				};
			};
			return {
				seed: await read(dealWithoutDate),
				copied: await read(dealWithDate),
			};
		},
		() => false,
	);
	assert.deepEqual(result.seed, { from_on: null, moves: [] });
	assert.equal(result.copied.from_on, "2025-01-01");
	assert.partialDeepStrictEqual(result.copied.moves, [
		{ verb: "move-phase", actor: "old_system", new_value: "pending" },
	]);
});

test("planVersionOf avoids @> on btree change_record and skips change when a deal has no plan dates", async () => {
	const withDate = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			tx
				.selectNoFrom(planVersionOf(sql.val(dealWithDate)).as("version"))
				.executeTakeFirstOrThrow(),
		() => true,
	);
	assert.equal(withDate.result.version, expectedPlanVersion);
	assert.equal(withDate.queries.length, 1);
	assert.doesNotMatch(
		withDate.queries[0]?.sql ?? "",
		/@>/,
		"planVersionOf must not use @> against the btree change_record index",
	);

	const withoutDate = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			tx
				.selectNoFrom(planVersionOf(sql.val(dealWithoutDate)).as("version"))
				.executeTakeFirstOrThrow(),
		() => true,
	);
	assert.equal(withoutDate.result.version, 0);
	const [withoutDatePlan] = withoutDate.plans;
	assert.ok(withoutDatePlan);
	const changeScans = [...planNodes(withoutDatePlan)]
		.filter((node) => node["Relation Name"] === "change")
		.map((node) => node["Actual Loops"]);
	assert.deepEqual(
		changeScans.filter((loops) => loops > 0),
		[],
		"a deal with no deal_plan_date rows must not scan change",
	);
});

test("stepsOf batches open step change_id lookups instead of scanning change per step", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => stepsOf(tx, sql.val(dealWithSteps)).execute(),
		() => true,
	);
	assert.equal(result.length, 6);
	assert.ok(result.every((step) => Number(step.change_id) > 0));
	const [stepsPlan] = plans;
	assert.ok(stepsPlan);
	const changeLoops = [...planNodes(stepsPlan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 1,
		`expected at most 1 scan of change across 6 open steps, got ${changeLoops}`,
	);
});

test("a signed representation agreement on the deal's files or mail secures representation on its day", async () => {
	const filed = id(31);
	const named = id(32);
	const mailed = id(33);
	const lookalike = id(34);
	const message = id(35);
	const both = id(36);
	const copied = id(37);
	const unsigned = id(38);
	const file = (
		n: number,
		deal: string,
		name: string,
		kind: string,
		at: string,
	) =>
		`('${id(n)}', '${name}', 'example/era-${n}', '${deal}', '${kind}', 1, 'application/pdf', repeat('${n % 10}', 64), 12, '${at}')`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('signed_representation_agreement', 'Signed representation agreement'),
			('representation_agreement', 'Representation agreement'), ('other', 'Other') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${filed}', 'Example Filed Agreement', 'lease', '${joe}'), ('${named}', 'Example Named Agreement', 'lease', '${joe}'),
			('${mailed}', 'Example Mailed Agreement', 'lease', '${joe}'), ('${lookalike}', 'Example Lookalike Files', 'lease', '${joe}'), ('${both}', 'Example Filed And Mailed', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at)
			select deal, 'research', '2025-01-02T15:00:00Z' from unnest(array['${filed}', '${named}', '${mailed}', '${lookalike}', '${both}']::uuid[]) deal;
		insert into document (id, name, r2_key, deal_id, kind, version, content_type, sha256, bytes, created_at) values
			${file(41, filed, "Example agreement.pdf", "signed_representation_agreement", "2025-03-04T18:00:00Z")},
			${file(42, filed, "Example replacement.pdf", "signed_representation_agreement", "2025-05-04T18:00:00Z")},
			${file(43, named, "Example_ERA_signed.pdf", "other", "2025-03-06T03:00:00Z")},
			${file(44, lookalike, "Example ERA draft.pdf", "other", "2025-03-07T18:00:00Z")},
			${file(45, lookalike, "Example New Era Dental signed plan.pdf", "other", "2025-03-07T18:00:00Z")},
			${file(46, lookalike, "Example signed ERA.pdf", "representation_agreement", "2025-03-07T18:00:00Z")},
			${file(49, lookalike, "Example ERA - Not Signed.pdf", "other", "2025-03-07T18:00:00Z")},
			${file(50, lookalike, "Example ERA to be signed.docx", "other", "2025-03-07T18:00:00Z")},
			${file(51, lookalike, "Example ERA signed template.docx", "other", "2025-03-07T18:00:00Z")},
			${file(52, lookalike, "Example Signed Representative Agreement.pdf", "other", "2025-03-07T18:00:00Z")},
			${file(53, lookalike, "Example ERA unsigned (signed copy to follow).pdf", "other", "2025-03-07T18:00:00Z")};
		insert into document (id, name, r2_key, deal_id, kind, version, content_type, sha256, bytes, created_at) values
			${file(48, both, "Example ERA executed.pdf", "other", "2025-03-20T18:00:00Z")};
		insert into document (id, name, r2_key, content_type) values
			('${id(47)}', 'Example Exclusive Representation Agreement (Completed).pdf', 'example/era-47', 'application/pdf'),
			('${id(54)}', 'Example ERA to be signed.docx', 'example/era-54', 'application/pdf'),
			('${id(55)}', 'Example ERA draft - signed by agent only.pdf', 'example/era-55', 'application/pdf');
		insert into activity (id, kind, happened_at) values ('${message}', 'email', '2025-03-09T16:00:00Z'),
			('${copied}', 'email', '2025-03-11T16:00:00Z'), ('${unsigned}', 'email', '2025-03-12T16:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${message}', 'example-era', 'client@example.test', 'Example signed', 'Example'),
				('${copied}', 'example-era-copy', 'client@example.test', 'Example signed', 'Example'),
				('${unsigned}', 'example-era-unsigned', 'joe@example.test', 'Example for signature', 'Example');
		insert into activity_about (activity_id, deal_id) values ('${message}', '${mailed}'), ('${copied}', '${both}'),
			('${unsigned}', '${lookalike}');
		insert into email_document (email_activity_id, document_id) values ('${message}', '${id(47)}'), ('${copied}', '${id(48)}'),
			('${unsigned}', '${id(46)}'), ('${unsigned}', '${id(54)}'), ('${unsigned}', '${id(55)}');
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joe}';
		insert into email_mailbox (activity_id, user_id) values ('${message}', '${joe}'), ('${copied}', '${joe}'),
			('${unsigned}', '${joe}');
		commit;`);
	const representation = async (viewer: string, deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			viewer,
			async (tx) => {
				const detail = await readNextDealDetail(tx, deal);
				assert.ok("plan" in detail);
				const [row] = detail.plan.rows.flatMap((row) =>
					row.kind === "todo" && row.id === "representation" ? [row] : [],
				);
				return row;
			},
			() => false,
		);
		return result;
	};
	assert.partialDeepStrictEqual(await representation(joe, filed), {
		state: "finished",
		to_on: "2025-03-04",
		settlement: {
			state: "proved_on_day",
			source: { source_kind: "signed_agreement", source_id: id(41) },
			corroborating: [{ source_id: id(42), occurred_on: "2025-05-04" }],
		},
	});
	assert.partialDeepStrictEqual(await representation(joe, named), {
		state: "finished",
		to_on: "2025-03-05",
	});
	assert.partialDeepStrictEqual(await representation(joe, mailed), {
		state: "finished",
		to_on: "2025-03-09",
		settlement: { source: { source_id: id(47) } },
	});
	assert.partialDeepStrictEqual(await representation(joe, both), {
		to_on: "2025-03-11",
		settlement: { source: { source_id: id(48) }, corroborating: [] },
	});
	assert.notEqual((await representation(dell, mailed))?.state, "finished");
	assert.notEqual((await representation(joe, lookalike))?.state, "finished");
});

const unsignedAgreementNames = [
	"ERA - Not Executed.pdf",
	"ERA - To Be Executed.docx",
	"ERA - Not Yet Signed.pdf",
	"ERA to be countersigned.pdf",
	"ERA - Not Completed.pdf",
	"ERA unexecuted.pdf",
	"ERA - Not Yet Executed.pdf",
	"ERA for signature.pdf",
	"ERA needs signature.pdf",
	"ERA - Pending Signature.pdf",
	"ERA - Not Fully Executed.pdf",
	"ERA signed by client - pending countersignature.pdf",
	"ERA signed by client - needs signature from agent.pdf",
	"ERA signed by client for signature by agent.pdf",
	"Signed Non-Representation Agreement.pdf",
];

test("a negated, pending or non-representation agreement name never secures representation, on files or mail", async () => {
	const base = 70;
	const filed = id(base);
	const mailed = id(base + 1);
	const mail = id(base + 2);
	const doc = (n: number) => id(base + 10 + n);
	const values = unsignedAgreementNames.map(
		(name, n) =>
			`('${doc(n)}', 'Example ${name}', 'example/negated-${n}', 'application/pdf')`,
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${filed}', 'Example Negated Filed', 'lease', '${joe}'), ('${mailed}', 'Example Negated Mailed', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${filed}', 'research', '2025-01-02T15:00:00Z'), ('${mailed}', 'research', '2025-01-02T15:00:00Z');
		insert into document (id, name, r2_key, content_type) values ${values.join(",")};
		update document set deal_id = '${filed}', kind = 'other', version = 1, sha256 = repeat('a', 64), bytes = 12,
			created_at = '2025-03-07T18:00:00Z' where id in (${unsignedAgreementNames.map((_, n) => `'${doc(n)}'`).join(",")});
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '2025-03-08T16:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', 'example-negated', 'client@example.test', 'Example', 'Example');
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${mailed}');
		insert into email_document (email_activity_id, document_id)
			select '${mail}', id from document where id in (${unsignedAgreementNames.map((_, n) => `'${doc(n)}'`).join(",")});
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joe}';
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${joe}');
		commit;`);
	const proofs = async (deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			async (tx) => {
				const detail = await readNextDealDetail(tx, deal);
				assert.ok("plan" in detail);
				return detail.plan.rows.flatMap((row) =>
					row.kind === "todo" && row.id === "representation" ? [row] : [],
				);
			},
			() => false,
		);
		return result;
	};
	for (const deal of [filed, mailed]) {
		const [row] = await proofs(deal);
		assert.ok(row);
		assert.equal(
			row.settlement?.state,
			"open",
			`${deal} counted an unsigned name: ${JSON.stringify(row.settlement)}`,
		);
	}
});

test("an earlier not-executed agreement does not outrank a later explicitly signed one", async () => {
	const deal = id(190);
	const abbreviated = id(191);
	const file = (n: number, d: string, name: string, at: string) =>
		`('${id(n)}', '${name}', 'example/order-${n}', '${d}', 'other', 1, 'application/pdf', repeat('b', 64), 12, '${at}')`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${deal}', 'Example Order Deal', 'lease', '${joe}'), ('${abbreviated}', 'Example Abbreviated Deal', 'lease', '${joe}');
		insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${deal}', 'research', '2025-01-02T15:00:00Z'), ('${abbreviated}', 'research', '2025-01-02T15:00:00Z');
		insert into document (id, name, r2_key, deal_id, kind, version, content_type, sha256, bytes, created_at) values
			${file(192, deal, "Example ERA - Not Executed.pdf", "2025-03-07T18:00:00Z")},
			${file(193, deal, "Example ERA - Executed.pdf", "2025-03-22T18:00:00Z")},
			${file(194, abbreviated, "Example Signed Non-Representation Agreement.pdf", "2025-03-07T18:00:00Z")},
			${file(195, abbreviated, "Example Exclusive Representation (Signed).pdf", "2025-03-22T18:00:00Z")};
		commit;`);
	const representation = async (target: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			async (tx) => {
				const detail = await readNextDealDetail(tx, target);
				assert.ok("plan" in detail);
				return detail.plan.rows.flatMap((row) =>
					row.kind === "todo" && row.id === "representation" ? [row] : [],
				);
			},
			() => false,
		);
		return result[0];
	};
	assert.partialDeepStrictEqual(await representation(deal), {
		state: "finished",
		to_on: "2025-03-22",
		settlement: { source: { source_id: id(193) }, corroborating: [] },
	});
	assert.partialDeepStrictEqual(await representation(abbreviated), {
		state: "finished",
		to_on: "2025-03-22",
		settlement: { source: { source_id: id(195) }, corroborating: [] },
	});
});
