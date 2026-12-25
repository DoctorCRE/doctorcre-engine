import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import type { z } from "zod";
import { evidence } from "../../shared/relationships-core.ts";
import { type Claim, reviewPage } from "../../shared/relationships-review.ts";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { blockedBy } from "../test-lock.ts";
import {
	beforeQuote,
	body,
	client,
	deal,
	dell,
	introductionMail,
	joe,
	lender,
	officeDay,
	quote,
} from "./review.test-support.ts";

type Partner = "joe" | "dell";
const vendorQuote = "I’m connecting you with Norah Example.";
const avery = { id: lender, name: "Avery Reed" };
const norah = { id: client, name: "Norah Example" };

async function scenario(t: TestContext) {
	const mail = introductionMail();
	await mail.setup();
	t.after(mail.cleanup);
	const { db, save, file, judge } = mail;

	const get = async <T>(user: Partner, path: string, shape: z.ZodType<T>) => {
		const [status, answer] = await save(
			{ user },
			`relationships/${path}`,
			{},
			"GET",
		);
		assert.equal(status, 200, JSON.stringify(answer));
		return shape.parse(answer);
	};
	const page = (user: Partner, cursor?: string | null) =>
		get(
			user,
			`review?mode=claims${cursor ? `&cursor=${cursor}` : ""}`,
			reviewPage,
		);
	const next = async (user: Partner) => {
		const { item } = await page(user);
		assert.ok(item);
		return item;
	};
	const decide = async (
		user: Partner,
		{ id, version }: Pick<Claim, "id" | "version">,
		decision: "confirm" | "dismiss",
		idempotency_key = randomUUID(),
	): Promise<{ status: number; [field: string]: unknown }> => {
		const [status, answer] = await save(
			{ user },
			`relationships/review/${id}`,
			{ idempotency_key, version, decision },
		);
		return { status, ...answer };
	};
	const find = async (
		owner: Partner,
		text: string,
		options?: Parameters<typeof file>[2],
	) => {
		const proof = await file(owner, text, options);
		assert.deepEqual(await judge(owner, proof), [200, { found: true }]);
		return proof;
	};
	// Three different introductions, so deciding one settles no other.
	const findThree = async () => {
		await find("dell", body);
		await find("joe", body, {
			sentBy: "client",
			recipients: ["joe", "lender"],
			day: "2026-11-04",
		});
		await find("dell", beforeQuote + vendorQuote, {
			sentBy: "lender",
			recipients: ["dell", "client"],
			phrase: vendorQuote,
			day: "2026-11-05",
		});
	};
	const recorded = async () =>
		(
			await db.query(
				`select vendor_id, introduced_party_id, introduced_by_user_id, made_by, maker_client_role,
					introduced_on::text, deal_id, source_job_id, changed_by_user_id
				from introduction where confirmed order by made_by`,
			)
		).rows;
	const dismissed = async () =>
		(
			await db.query(
				`select activity_id, vendor_id, introduced_party_id, made_by, changed_by_user_id
				from introduction_dismissal`,
			)
		).rows;
	return {
		...mail,
		find,
		findThree,
		get,
		page,
		next,
		decide,
		recorded,
		dismissed,
	};
}

const empty = {
	mode: "claims",
	item: null,
	remaining: 0,
	next_cursor: null,
};

test("Joe confirms a claim found in Dell's mailbox and it leaves both reviews", async (t) => {
	const { find, page, next, decide, recorded } = await scenario(t);
	assert.deepEqual(await page("joe"), empty);
	const { activity_id } = await find("dell", body);
	const shown = await page("joe");
	assert.deepEqual(await page("dell"), shown);
	const claim = await next("joe");
	assert.deepEqual(shown, {
		mode: "claims",
		item: {
			id: claim.id,
			activity_id,
			vendor: avery,
			introduced_party: norah,
			made_by: "team",
			deal: { id: deal, name: "Example Suite" },
			quote,
			on: officeDay,
			mailbox_partner: "dell",
			facts: [
				{
					id: `introduction:${claim.id}`,
					text: "Joe introduced Norah Example to Avery Reed.",
					on: officeDay,
					precision: "day",
					trust: "suggested",
					partner: "dell",
				},
			],
			version: claim.version,
		},
		remaining: 1,
		next_cursor: null,
	});
	const receipt = await decide("joe", claim, "confirm");
	assert.equal(receipt.status, 200);
	assert.notEqual(receipt.version, claim.version);
	assert.deepEqual(await recorded(), [
		{
			vendor_id: lender,
			introduced_party_id: client,
			introduced_by_user_id: joe,
			made_by: "team",
			maker_client_role: null,
			introduced_on: officeDay,
			deal_id: deal,
			source_job_id: claim.id,
			changed_by_user_id: joe,
		},
	]);
	assert.deepEqual(await page("joe"), empty);
	assert.deepEqual(await page("dell"), empty);
});

test("a dismissed claim stays dismissed for both partners when its judgment runs again", async (t) => {
	const { db, find, judge, page, next, decide, recorded, dismissed } =
		await scenario(t);
	const proof = await find("dell", body);
	const claim = await next("joe");
	assert.equal((await decide("joe", claim, "dismiss")).status, 200);
	const row = {
		activity_id: proof.activity_id,
		vendor_id: lender,
		introduced_party_id: client,
		made_by: "team",
		changed_by_user_id: joe,
	};
	assert.deepEqual(await dismissed(), [row]);
	await db.query("delete from doc_judgment_job where id = $1", [claim.id]);
	assert.deepEqual(await judge("dell", proof), [200, { found: true }]);
	const { rows } = await db.query(
		"select id from doc_judgment_job where kind = 'introduction' and state = 'answered'",
	);
	assert.equal(rows.length, 1);
	assert.notEqual(rows[0].id, claim.id);
	assert.deepEqual(await page("joe"), empty);
	assert.deepEqual(await page("dell"), empty);
	assert.deepEqual(await recorded(), []);
	// The same people introduced the other way in that email is a different claim.
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [joe]);
	await db.query("update introduction_dismissal set made_by = 'vendor'");
	await db.query("commit");
	assert.equal((await page("joe")).remaining, 1);
	// Another email about the same people is a new claim.
	await find("joe", body, { day: "2026-11-06" });
	assert.equal((await page("dell")).remaining, 2);
});

test("a partner reads the other's answered introductions and no other judgment", async (t) => {
	const { db, writerUrl, find } = await scenario(t);
	await find("dell", body);
	await db.query(
		`update doc_judgment_job set state = 'answered', result = '{}' where kind = 'email_summary'`,
	);
	const kinds = (user: Partner) =>
		nextTransaction(writerUrl, "job", async (tx) => {
			await stampNextSave(tx, { user });
			const { rows } = await sql<{ kind: string }>`
				select distinct kind from doc_judgment_job where owner_user_id = ${dell}`.execute(
				tx,
			);
			return rows.map(({ kind }) => kind);
		});
	assert.deepEqual(await kinds("joe"), ["introduction"]);
	assert.ok((await kinds("dell")).includes("email_summary"));
	await db.query(
		"update doc_judgment_job set state = 'queued', result = null where kind = 'introduction'",
	);
	assert.deepEqual(await kinds("joe"), []);
});

test("a cursor passes a claim without deciding it and the count covers both mailboxes", async (t) => {
	const { findThree, page, decide, save } = await scenario(t);
	await findThree();
	const first = await page("joe");
	const second = await page("joe", first.next_cursor);
	const third = await page("joe", second.next_cursor);
	assert.deepEqual(
		[first, second, third].map(({ item, remaining }) => [
			item?.made_by,
			item?.on,
			item?.mailbox_partner,
			item?.facts[0]?.text,
			remaining,
		]),
		[
			[
				"vendor",
				"2026-11-05",
				"dell",
				"Avery Reed introduced Norah Example to us.",
				3,
			],
			[
				"client",
				"2026-11-04",
				"joe",
				"Norah Example introduced Avery Reed to us.",
				3,
			],
			[
				"team",
				officeDay,
				"dell",
				"Joe introduced Norah Example to Avery Reed.",
				3,
			],
		],
	);
	assert.equal(third.next_cursor, null);
	assert.deepEqual(await page("dell"), first);

	// The cursor keeps its place after its own claim is decided.
	assert.ok(second.item && third.item);
	await decide("dell", second.item, "dismiss");
	assert.deepEqual(await page("joe", second.next_cursor), {
		...third,
		remaining: 2,
	});
	// Deciding the last claim brings back the one that was passed.
	await decide("dell", third.item, "confirm");
	assert.deepEqual(await page("joe", second.next_cursor), {
		...first,
		remaining: 1,
		next_cursor: null,
	});

	const [status, answer] = await save(
		{ user: "joe" },
		"relationships/review?mode=claims&cursor=example",
		{},
		"GET",
	);
	assert.deepEqual([status, answer.error], [400, "invalid_field_value"]);
});

test("a decision needs the claim as the partner saw it", async (t) => {
	const { db, find, next, decide, recorded, dismissed } = await scenario(t);
	await find("dell", body);
	const claim = await next("joe");
	const old = { ...claim, version: "0".repeat(64) };
	for (const decision of ["confirm", "dismiss"] as const) {
		const refused = await decide("joe", old, decision);
		assert.equal(refused.status, 409);
		assert.equal(refused.error, "version_conflict");
		assert.equal(refused.current_version, claim.version);
		const absent = await decide("joe", { ...claim, id: joe }, decision);
		assert.deepEqual([absent.status, absent.error], [404, "not_found"]);
	}
	assert.deepEqual([await recorded(), await dismissed()], [[], []]);

	// The quote no longer names a recipient, so the email supports no claim.
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query("update party set name = 'Another Reed' where id = $1", [
		lender,
	]);
	await db.query("commit");
	const gone = await decide("joe", claim, "confirm");
	assert.deepEqual([gone.status, gone.error], [404, "not_found"]);
	assert.deepEqual(await recorded(), []);
});

test("a retried decision answers the same receipt and a decided claim keeps its decision", async (t) => {
	const { findThree, page, decide, recorded, dismissed } = await scenario(t);
	await findThree();
	const { item: byVendor, next_cursor } = await page("dell");
	const { item: byClient } = await page("dell", next_cursor);
	assert.ok(byVendor && byClient);
	for (const [claim, decision, other] of [
		[byVendor, "confirm", "dismiss"],
		[byClient, "dismiss", "confirm"],
	] as const) {
		const key = randomUUID();
		const saved = await decide("joe", claim, decision, key);
		assert.equal(saved.status, 200);
		assert.deepEqual(await decide("joe", claim, decision, key), {
			...saved,
			replayed: true,
		});
		const late = await decide("dell", claim, other);
		assert.deepEqual([late.status, late.current_version], [409, saved.version]);
		const decided = { id: claim.id, version: String(saved.version) };
		assert.deepEqual(await decide("dell", decided, decision), saved);
		const reversed = await decide("dell", decided, other);
		assert.deepEqual([reversed.status, reversed.error], [404, "not_found"]);
	}
	assert.deepEqual(
		(await recorded()).map(({ made_by }) => made_by),
		["vendor"],
	);
	assert.deepEqual(
		(await dismissed()).map(({ made_by }) => made_by),
		["client"],
	);
	assert.equal((await page("joe")).remaining, 1);
});

test("both partners deciding one claim at once record one decision", async (t) => {
	const { db, find, next, decide, recorded, dismissed } = await scenario(t);
	await find("dell", body);
	const claim = await next("joe");
	await db.query("begin");
	await db.query(
		"select pg_advisory_xact_lock(hashtextextended('introduction:' || $1, 0))",
		[lender],
	);
	const confirming = decide("joe", claim, "confirm");
	const first = await blockedBy(db, confirming);
	const dismissing = decide("dell", claim, "dismiss");
	const second = await blockedBy(db, dismissing, first);
	await db.query("commit");
	assert.ok(first && second);
	assert.deepEqual(
		[(await confirming).status, (await dismissing).status],
		[200, 409],
	);
	assert.equal((await recorded()).length, 1);
	assert.deepEqual(await dismissed(), []);
});

test("evidence names a pending claim and then the introduction it became", async (t) => {
	const { db, save, find, get, next, decide } = await scenario(t);
	await find("dell", body);
	const claim = await next("joe");
	const read = (id: string) =>
		get("joe", `evidence/introduction:${id}`, evidence);
	const missing = async (id: string) => {
		const [status, answer] = await save(
			{ user: "joe" },
			`relationships/evidence/introduction:${id}`,
			{},
			"GET",
		);
		assert.deepEqual([status, answer.error], [404, "not_found"]);
	};
	const found = {
		sentence: "Joe introduced Norah Example to Avery Reed.",
		on: officeDay,
		precision: "day",
		partner: "dell",
		provenance: "Email in Dell's mailbox",
		disagreement: null,
	};
	assert.deepEqual(await read(claim.id), {
		...found,
		id: `introduction:${claim.id}`,
		trust: "suggested",
		corrections: [
			{ command: "review", label: "Review introduction", blocked: null },
		],
	});
	await decide("joe", claim, "confirm");
	const {
		rows: [{ id }],
	} = await db.query("select id from introduction");
	assert.deepEqual(await read(id), {
		...found,
		id: `introduction:${id}`,
		trust: "recorded",
		corrections: [],
	});
	await missing(claim.id);
	await missing(randomUUID());

	const [byJoe, byImport] = [randomUUID(), randomUUID()];
	await db.query(`begin; set local engine.user_id = '${joe}';
		insert into introduction (id, vendor_id, made_by, introduced_party_id)
			values ('${byJoe}', '${lender}', 'vendor', '${client}');
		commit;
		begin; set local engine.job = 'old_system';
		insert into introduction (id, vendor_id, made_by, introduced_party_id, maker_client_role, deal_id, introduced_on)
			values ('${byImport}', '${lender}', 'client', '${client}', 'client', '${deal}', '2020-01-02');
		commit;`);
	assert.deepEqual(await read(byJoe), {
		id: `introduction:${byJoe}`,
		sentence: "Avery Reed introduced Norah Example to us.",
		on: null,
		precision: "unknown",
		trust: "recorded",
		partner: "joe",
		provenance: "Recorded introduction",
		disagreement: null,
		corrections: [],
	});
	const imported = await read(byImport);
	assert.equal(imported.sentence, "Norah Example introduced Avery Reed to us.");
	assert.deepEqual(
		[imported.on, imported.precision, imported.partner],
		["2020-01-02", "day", null],
	);
});

const docQuote = "Norah Example, meet Avery Reed. You two should compare notes";
const docBody = `${beforeQuote}${docQuote} this week.`;
/** What Doc saves for `docQuote` before anyone files the email. */
const docIntroduction = {
	vendor_id: lender,
	introduced_party_id: client,
	introduced_by_user_id: joe,
	made_by: "team",
	deal_id: null,
	quote: docQuote,
};

async function docScenario(t: TestContext) {
	const base = await scenario(t);
	const { db, file, judgeWithDoc, page, save } = base;
	const change = async (statements: string) => {
		await db.query(
			`begin; set local engine.job = 'old_system'; ${statements}; commit;`,
		);
	};
	const fileTo = (activity: string, to: string) =>
		change(`delete from activity_about where activity_id = '${activity}' and deal_id is not null;
			insert into activity_about (activity_id, deal_id) values ('${activity}', '${to}')`);
	/** Doc judges the email first, and a partner files it afterwards. */
	const findWithDoc = async (
		text = docBody,
		introduction: object = docIntroduction,
		options?: Parameters<typeof file>[2],
	) => {
		const { activity_id } = await file("joe", text, {
			...options,
			filed: false,
		});
		await judgeWithDoc("joe", introduction);
		assert.deepEqual(await page("joe"), empty);
		await fileTo(activity_id, deal);
		return activity_id;
	};
	const onDeal = async (record: string) => {
		const [status, { suggestions }] = await save(
			{ user: "joe" },
			`relationships/mail-introductions?record=deal:${record}`,
			{},
			"GET",
		);
		assert.equal(status, 200);
		assert.ok(Array.isArray(suggestions));
		return suggestions;
	};
	const confirmOnDeal = (suggestion: { id: string; version: string }) =>
		save(
			{ user: "joe" },
			`relationships/mail-introductions/${suggestion.id}/confirm`,
			{ version: suggestion.version, idempotency_key: randomUUID() },
		);
	const gone = async (scenario: string) => {
		assert.deepEqual(await page("joe"), empty, scenario);
		assert.deepEqual(await onDeal(deal), [], scenario);
	};
	const unconfirmed = async () =>
		(await db.query("select from introduction where not confirmed")).rowCount;
	return {
		...base,
		change,
		confirmOnDeal,
		fileTo,
		findWithDoc,
		gone,
		onDeal,
		unconfirmed,
	};
}

test("an introduction Doc judged before the email was filed waits for a partner once it is", async (t) => {
	const { findWithDoc, onDeal, next, page, decide, recorded, unconfirmed } =
		await docScenario(t);
	const activity_id = await findWithDoc();
	assert.equal(await unconfirmed(), 1);
	const claim = await next("dell");
	assert.partialDeepStrictEqual(claim, {
		activity_id,
		vendor: avery,
		introduced_party: norah,
		made_by: "team",
		deal: { id: deal, name: "Example Suite" },
		quote: docQuote,
		on: officeDay,
		mailbox_partner: "joe",
	});
	const [suggestion, ...others] = await onDeal(deal);
	assert.deepEqual(others, []);
	assert.deepEqual(suggestion, {
		id: claim.id,
		version: suggestion.version,
		maker: "Joe",
		direction: "team",
		date: officeDay,
		deal: "Example Suite",
		quote: docQuote,
		from: "Norah Example",
		to: "Avery Reed",
		recipients: ["Norah Example", "Avery Reed"],
	});
	assert.equal((await decide("dell", claim, "confirm")).status, 200);
	assert.partialDeepStrictEqual(await recorded(), [
		{
			vendor_id: lender,
			introduced_party_id: client,
			introduced_by_user_id: joe,
			made_by: "team",
			deal_id: deal,
			source_job_id: claim.id,
		},
	]);
	assert.equal(await unconfirmed(), 0);
	assert.deepEqual(await page("joe"), empty);
	assert.deepEqual(await onDeal(deal), []);
});

test("a partner can confirm Doc's introduction on the deal or dismiss it", async (t) => {
	const { findWithDoc, onDeal, confirmOnDeal, next, decide, recorded, gone } =
		await docScenario(t);
	await findWithDoc();
	assert.equal((await decide("joe", await next("joe"), "dismiss")).status, 200);
	await gone("dismissed");
	assert.deepEqual(await recorded(), []);
	await findWithDoc(docBody, docIntroduction, {
		day: "2026-11-06",
		conversation: "another-example-thread",
	});
	const [suggestion] = await onDeal(deal);
	assert.equal((await confirmOnDeal(suggestion))[0], 200);
	assert.equal((await recorded()).length, 1);
	await gone("confirmed");
});

test("Doc's introduction follows the email to another deal and refuses the old version", async (t) => {
	const {
		change,
		findWithDoc,
		fileTo,
		onDeal,
		confirmOnDeal,
		next,
		decide,
		recorded,
		gone,
	} = await docScenario(t);
	const [secondDeal, otherDeal, otherClient] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await change(`insert into party (id, kind, name, how_found) values ('${otherClient}', 'person', 'Quinn Example', 'inbound');
		insert into party_role (party_id, role) values ('${otherClient}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${secondDeal}', 'Example Annex', '${joe}'), ('${otherDeal}', 'Example Tower', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${secondDeal}', '${client}', 'client'), ('${otherDeal}', '${otherClient}', 'client')`);
	const activity_id = await findWithDoc();
	const claim = await next("joe");
	const [suggestion] = await onDeal(deal);

	await fileTo(activity_id, secondDeal);
	const moved = await next("joe");
	assert.deepEqual(moved.deal, { id: secondDeal, name: "Example Annex" });
	assert.deepEqual(await onDeal(deal), []);
	const [movedSuggestion] = await onDeal(secondDeal);
	assert.equal(movedSuggestion.deal, "Example Annex");
	const stale = await decide("joe", claim, "confirm");
	assert.deepEqual([stale.status, stale.current_version], [409, moved.version]);
	const [status, refusal] = await confirmOnDeal(suggestion);
	assert.deepEqual([status, refusal.error], [409, "version_conflict"]);

	await fileTo(activity_id, otherDeal);
	await gone("another client's deal");
	assert.deepEqual(await onDeal(otherDeal), []);
	assert.equal((await confirmOnDeal(movedSuggestion))[0], 409);
	assert.equal((await decide("joe", moved, "confirm")).status, 404);
	assert.deepEqual(await recorded(), []);

	await fileTo(activity_id, secondDeal);
	assert.equal((await confirmOnDeal(movedSuggestion))[0], 200);
	assert.partialDeepStrictEqual(await recorded(), [{ deal_id: secondDeal }]);
});

test("a saved introduction the email no longer supports is not offered", async (t) => {
	const { change, db, findWithDoc, gone, page } = await docScenario(t);
	const other = randomUUID();
	await change(`insert into party (id, kind, name) values ('${other}', 'person', 'Quinn Example');
		insert into party_role (party_id, role) values ('${other}', 'vendor')`);
	const activity_id = await findWithDoc();
	const {
		rows: [saved],
	} = await db.query(
		"select id, result from doc_judgment_job where kind = 'introduction'",
	);
	const setResult = (result: object) =>
		db.query("update doc_judgment_job set result = $2 where id = $1", [
			saved.id,
			result,
		]);
	const finding = (altered: object) => ({
		...saved.result,
		introductions: [{ ...docIntroduction, ...altered }],
	});
	for (const [scenario, result] of Object.entries({
		"another vendor": finding({ vendor_id: other }),
		"another client": finding({ introduced_party_id: other }),
		"another partner": finding({ introduced_by_user_id: dell }),
		"no partner": finding({ introduced_by_user_id: null }),
		"another maker": finding({ made_by: "client" }),
		"an altered quote": finding({ quote: docQuote.replace("meet", "greet") }),
		"a quote naming no vendor": finding({ quote: "Norah Example, meet" }),
		"another day": { ...saved.result, introduced_on: "2026-11-03" },
	})) {
		await setResult(result);
		await gone(scenario);
	}
	await setResult(saved.result);
	assert.equal((await page("joe")).remaining, 1);

	for (const [scenario, apply, undo] of [
		[
			"a renamed vendor",
			`update party set name = 'Another Reed' where id = '${lender}'`,
			`update party set name = 'Avery Reed' where id = '${lender}'`,
		],
		[
			"a client no longer on the deal",
			`delete from deal_party where deal_id = '${deal}'`,
			`insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client')`,
		],
		[
			"an email dated another day",
			`update activity set happened_at = happened_at + interval '1 day' where id = '${activity_id}'`,
			`update activity set happened_at = happened_at - interval '1 day' where id = '${activity_id}'`,
		],
		[
			"a quote found only in the reply history",
			`update email set authored = 'Thanks, both.', history = body, body = 'Thanks, both.' || E'\n\n' || body where activity_id = '${activity_id}'`,
			`update email set body = history, authored = null, history = null where activity_id = '${activity_id}'`,
		],
	] as const) {
		await change(apply);
		await gone(scenario);
		await change(undo);
		assert.equal((await page("joe")).remaining, 1, `${scenario}, undone`);
	}
});

test("a stored split that runs past the reply marker offers only what the sender wrote above it", async (t) => {
	const { change, findWithDoc, gone, next, onDeal } = await docScenario(t);
	const marker = "\n\n-----Original Message-----\n";
	const splitWholeBody = (activity_id: string) =>
		change(
			`update email set authored = body, history = '' where activity_id = '${activity_id}'`,
		);
	await splitWholeBody(
		await findWithDoc(`Thanks, both.${marker}${docQuote} this week.`),
	);
	await gone("a quote below the reply marker");

	const activity_id = await findWithDoc(
		`${docBody}${marker}Can you help?`,
		docIntroduction,
		{ day: "2026-11-06" },
	);
	await splitWholeBody(activity_id);
	assert.partialDeepStrictEqual(await next("joe"), {
		activity_id,
		quote: docQuote,
	});
	assert.equal((await onDeal(deal)).length, 1);
});

test("a quote in other words names the person each maker introduced", async (t) => {
	const {
		change,
		confirmOnDeal,
		db,
		decide,
		find,
		findWithDoc,
		gone,
		next,
		onDeal,
	} = await docScenario(t);
	const say = (quote: string) =>
		db.query(
			`update doc_judgment_job set result = jsonb_set(result, '{introductions,0,quote}', to_jsonb($1::text))
			where kind = 'introduction' and state = 'answered'`,
			[quote],
		);
	const inOtherWords = async (named: string, unnamed: string) => {
		await say(unnamed);
		await gone(unnamed);
		await say(named);
		const claim = await next("joe");
		assert.equal(claim.quote, named);
		assert.equal((await decide("joe", claim, "dismiss")).status, 200);
	};
	const lenderNamed = "Avery Reed has been our lender for years";
	await find("joe", `${body}\n${lenderNamed}. Norah Example says hello.`, {
		sentBy: "client",
		recipients: ["joe", "lender"],
	});
	await inOtherWords(lenderNamed, "Norah Example says hello");
	await db.query("delete from doc_judgment_job");
	const clientNamed = "Norah Example is looking for space";
	await find(
		"joe",
		`${beforeQuote}${vendorQuote}\n${clientNamed}. Avery Reed says hello.`,
		{
			sentBy: "lender",
			recipients: ["joe", "client"],
			phrase: vendorQuote,
			day: "2026-11-05",
		},
	);
	await inOtherWords(clientNamed, "Avery Reed says hello");
	await db.query("delete from doc_judgment_job");

	// Doc may name the vendor's firm instead of the person copied on the email.
	const firm = randomUUID();
	await change(`insert into party (id, kind, name) values ('${firm}', 'company', 'Example Lending');
		insert into party_company (person_id, company_id) values ('${lender}', '${firm}');
		delete from party_role where party_id = '${lender}';
		insert into party_role (party_id, role) values ('${firm}', 'vendor')`);
	const firmQuote = "Norah Example, the Example Lending team can help";
	await findWithDoc(
		`${beforeQuote}${firmQuote}.`,
		{ ...docIntroduction, vendor_id: firm, quote: firmQuote },
		{ day: "2026-11-06" },
	);
	assert.deepEqual((await next("joe")).vendor, {
		id: firm,
		name: "Example Lending",
	});
	const [firmClaim] = await onDeal(deal);
	assert.equal((await confirmOnDeal(firmClaim))[0], 200);

	// A sender who copies themselves has introduced nobody.
	await change(`insert into party_role (party_id, role) values ('${lender}', 'client');
		update party set how_found = 'inbound' where id = '${lender}';
		update deal_party set party_id = '${lender}' where deal_id = '${deal}'`);
	const ownQuote = "Avery Reed is now with Example Lending";
	await findWithDoc(
		`${beforeQuote}${ownQuote}.`,
		{
			vendor_id: firm,
			introduced_party_id: lender,
			introduced_by_user_id: null,
			made_by: "vendor",
			deal_id: null,
			quote: ownQuote,
		},
		{ sentBy: "lender", recipients: ["joe", "lender"], day: "2026-11-07" },
	);
	for (const maker of ["vendor", "client"]) {
		await db.query(
			`update doc_judgment_job set result = jsonb_set(result, '{introductions,0,made_by}', to_jsonb($1::text))
			where kind = 'introduction' and state = 'answered'`,
			[maker],
		);
		await gone(`${maker} copied on their own email`);
	}
});
