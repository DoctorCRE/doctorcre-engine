import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	commandReceipt,
	decisionOf,
	evidence,
} from "../../shared/relationships-core.ts";
import { teamBody, teamBook } from "../../shared/relationships-team.ts";
import { readSchema } from "../test-copy.ts";
import { partnerApp } from "../worker.ts";
import {
	avery,
	blake,
	casey,
	centralDay,
	client,
	deal,
	dell,
	f1,
	finley,
	id,
	joe,
	lender,
	market,
	noClientDeal,
	otherDeal,
	teamScenario,
	tran,
} from "./team.test-support.ts";

const teamDecision = decisionOf(teamBody);
const onDeal = `node=deal:${deal}&context=deal&service=lender`;

function seatApi(save: Awaited<ReturnType<typeof teamScenario>>["save"]) {
	const request = (
		path: string,
		body: object = {},
		user = "joe",
		method = "POST",
	) => save({ user }, `relationships/${path}`, body, method);
	const get = (path: string) => request(path, {}, "joe", "GET");
	const decision = async (subject = onDeal) => {
		const [status, body] = await get(`decision?view=team&${subject}`);
		assert.equal(status, 200, JSON.stringify(body));
		return teamDecision.parse(body);
	};
	const write = (path: string, version: string, body: object, user = "joe") =>
		request(
			path,
			{ ...lender, version, idempotency_key: randomUUID(), ...body },
			user,
		);
	const answer = (version: string, answer: string) =>
		write("seat-answer", version, { answer });
	return { request, get, decision, write, answer };
}

test("the book groups service needs across both owners including missing markets and clients", async (t) => {
	const { save } = await teamScenario(t);
	const { get, decision } = seatApi(save);
	const [status, body] = await get("book?view=team&mode=seats&kind=lender");
	assert.equal(status, 200, JSON.stringify(body));
	const book = teamBook.parse(body);
	assert.equal(book.total, 3);
	assert.deepEqual(
		book.groups.map(({ state, count }) => [state, count]),
		[["open", 3]],
	);
	const rows = book.groups.flatMap((g) => g.rows);
	assert.deepEqual(
		rows.map((row) => [
			row.deal.id,
			row.owner,
			row.market?.name ?? null,
			row.due_on,
			row.steps,
		]),
		[
			[deal, "joe", "Example Market", "2026-12-30", 2],
			[otherDeal, "dell", null, null, 2],
			[noClientDeal, "dell", "Example Market", null, 2],
		],
	);
	assert.equal(rows.find((row) => row.deal.id === noClientDeal)?.client, null);
	const [filteredStatus, filtered] = await get(
		"book?view=team&mode=seats&owner=dell&q=Unassigned",
	);
	assert.equal(filteredStatus, 200);
	assert.equal(teamBook.parse(filtered).total, 1);
	assert.equal((await decision()).body.seat?.state, "open");
	const missing = await decision(`node=deal:${otherDeal}&context=deal`);
	assert.equal(missing.body.seat?.market, null);
	assert.equal(missing.body.candidates?.shown.length, 0);
	for (const context of ["client", "vendor"]) {
		const view = await decision(`node=party:${tran}&context=${context}`);
		assert.deepEqual(view.subject, { kind: "party", id: tran, context });
	}
});

test("seat answers, offers, choice, roster removal and client change follow the recorded state", async (t) => {
	const { save, seed, db } = await teamScenario(t);
	const { get, decision, write, answer } = seatApi(save);
	await seed(
		`insert into deal_origin(deal_id,kind,client_party_id) values ('${deal}','direct','${tran}')`,
	);
	const initial = await decision();
	assert.equal((await answer(initial.version, "wants_names"))[0], 200);
	const wanted = await decision();
	assert.equal(wanted.body.seat?.state, "wants_names");
	const [offeredStatus, offeredReceipt] = await write(
		"seat-offer",
		wanted.version,
		{ provider_party_ids: [avery, blake] },
	);
	assert.equal(offeredStatus, 200, JSON.stringify(offeredReceipt));
	const offered = await decision();
	assert.equal(offered.version, commandReceipt.parse(offeredReceipt).version);
	assert.equal(offered.body.seat?.state, "names_offered");
	assert.deepEqual(
		offered.body.offers[0]?.names.map(({ id, firm }) => [id, firm?.id]),
		[
			[avery, f1],
			[blake, f1],
		],
	);
	const offer = offered.body.offers[0];
	assert.ok(offer);
	for (const ref of [`seat:${deal}:lender`, `offer:${offer.id}`]) {
		const [status, body] = await get(`evidence/${ref}`);
		assert.equal(status, 200);
		assert.equal(evidence.parse(body).id, ref);
	}
	const [removeStatus, remove] = await answer(offered.version, "open");
	assert.equal(removeStatus, 409);
	assert.equal(remove.error, "names_already_offered");
	assert.equal(
		(
			await write("seat-choice", offered.version, { provider_party_id: casey })
		)[0],
		200,
	);
	const chosen = await decision();
	assert.equal(chosen.body.seat?.state, "chosen");
	assert.equal(chosen.body.seat?.provider?.id, casey);
	assert.deepEqual(chosen.body.offers, offered.body.offers);
	assert.equal(chosen.body.roster.find((p) => p.id === casey)?.role, "lender");
	assert.equal((await db.query("select from introduction")).rowCount, 0);
	assert.deepEqual(
		(await db.query("select kind,client_party_id from deal_origin")).rows,
		[{ kind: "direct", client_party_id: tran }],
	);

	await seed(
		`delete from deal_party where deal_id='${deal}' and party_id='${casey}'`,
	);
	const removed = await decision();
	assert.equal(removed.body.seat?.state, "names_offered");
	assert.equal(removed.body.seat?.provider, null);
	await seed(
		`update deal_party set party_id='${client}' where deal_id='${deal}' and role='client'`,
	);
	const changed = await decision();
	assert.equal(changed.body.seat?.state, "open");
	assert.equal((await db.query("select from deal_service_answer")).rowCount, 1);
	assert.equal((await db.query("select from deal_service_offer")).rowCount, 1);
});

test("commands reject four names, held or unchecked people and an invalid state", async (t) => {
	const { save, seed } = await teamScenario(t);
	const { decision, answer, write } = seatApi(save);
	const open = await decision();
	assert.equal(
		(
			await write("seat-offer", open.version, {
				provider_party_ids: [avery, blake, casey, finley],
			})
		)[0],
		400,
	);
	const [early, refusal] = await write("seat-offer", open.version, {
		provider_party_ids: [avery],
	});
	assert.equal(early, 409);
	assert.equal(refusal.current_version, open.version);
	assert.equal((await answer(open.version, "wants_names"))[0], 200);
	const wanted = await decision();
	const [held, heldBody] = await write("seat-offer", wanted.version, {
		provider_party_ids: [finley],
	});
	assert.equal(held, 422);
	assert.equal(heldBody.error, "provider_ineligible");
	assert.equal(heldBody.party_id, finley);
	await seed(`update deal set market_id=null where id='${deal}'`);
	const unknown = await decision();
	assert.equal(
		(
			await write("seat-offer", unknown.version, {
				provider_party_ids: [avery],
			})
		)[0],
		422,
	);
	assert.equal((await answer(unknown.version, "open"))[0], 200);
	assert.equal((await decision()).body.seat?.state, "open");
});

test("a choice is dated the day it was recorded, not the day the client asked for names", async (t) => {
	const { save, seed, db } = await teamScenario(t);
	const { decision, answer, write } = seatApi(save);
	const [asked] = await answer((await decision()).version, "wants_names");
	assert.equal(asked, 200);
	await seed("update deal_service_answer set answered_on = answered_on - 40");
	const { version } = await decision();
	const [chose] = await write("seat-choice", version, {
		provider_party_id: avery,
	});
	assert.equal(chose, 200);
	assert.deepEqual(
		(
			await db.query(
				`select answered_on = ${centralDay} as today from deal_service_answer`,
			)
		).rows,
		[{ today: true }],
	);
});

test("two partners using one version get one choice and one conflict", async (t) => {
	const { save, db } = await teamScenario(t);
	const { decision, answer, write } = seatApi(save);
	assert.equal(
		(await answer((await decision()).version, "wants_names"))[0],
		200,
	);
	const { version } = await decision();
	const results = await Promise.all([
		write("seat-choice", version, { provider_party_id: avery }),
		write("seat-choice", version, { provider_party_id: casey }, "dell"),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	const conflict = results.find(([status]) => status === 409)?.[1];
	assert.equal(conflict?.error, "version_conflict");
	assert.equal(conflict?.current_version, (await decision()).version);
	assert.equal(
		(await db.query("select from deal_party where role='lender'")).rowCount,
		1,
	);
});

test("an offer replay returns its saved version and one batch", async (t) => {
	const { save, db } = await teamScenario(t);
	const { decision, answer, request } = seatApi(save);
	assert.equal(
		(await answer((await decision()).version, "wants_names"))[0],
		200,
	);
	const command = {
		...lender,
		version: (await decision()).version,
		idempotency_key: randomUUID(),
		provider_party_ids: [avery],
	};
	const first = await request("seat-offer", command);
	assert.equal(first[0], 200);
	assert.deepEqual(await request("seat-offer", command), [
		200,
		{ ...first[1], replayed: true },
	]);
	assert.equal((await db.query("select from deal_service_offer")).rowCount, 1);
});

test("a merge keeps the chosen survivor and one name on the original offer", async (t) => {
	const { save, seed, db } = await teamScenario(t);
	const { decision, answer, write } = seatApi(save);
	assert.equal(
		(await answer((await decision()).version, "wants_names"))[0],
		200,
	);
	assert.equal(
		(
			await write("seat-offer", (await decision()).version, {
				provider_party_ids: [avery, casey],
			})
		)[0],
		200,
	);
	assert.equal(
		(
			await write("seat-choice", (await decision()).version, {
				provider_party_id: avery,
			})
		)[0],
		200,
	);
	await seed(`update party_territory set started_on=${centralDay}-100 where party_id='${avery}';
		insert into deal_party (deal_id,party_id,role) values ('${deal}','${casey}','lender');
		select merge_party('${avery}','${casey}');`);
	const merged = await decision();
	assert.equal(merged.body.seat?.provider?.id, casey);
	assert.deepEqual(
		merged.body.offers[0]?.names.map((p) => p.id),
		[casey],
	);
	assert.equal(
		(await db.query("select from deal_party where role='lender'")).rowCount,
		1,
	);
});

test("a real read-only session cannot write a seat row or save receipt", async (t) => {
	const { db, writerUrl, readerUrl } = await teamScenario(t);
	await db.query(await readSchema("partner-auth.sql"));
	const origin = "https://app.example.test";
	const secret = "example-team-read-only-secret-1234";
	const token = id(71);
	await db.query(`insert into doctorcre_auth."user"
		(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('joe','${joe}','Example Partner','joe@example.test',true,now(),now());
		insert into doctorcre_auth.account
		(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('joe','joe','google','joe',now(),now());
		insert into doctorcre_auth.session
		(id,"userId",token,origin,"csrfToken","googleAuthenticatedAt","createdAt","expiresAt","updatedAt",read_only)
		values ('${token}','joe','${token}','${origin}','example',now(),now(),now()+interval '15 minutes',now(),true);`);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const authUrl = new URL(writerUrl);
	authUrl.username = "postgres";
	const response = await partnerApp.request(
		`${origin}/api/engine/relationships/seat-answer`,
		{
			method: "POST",
			headers: {
				cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
				origin,
				"sec-fetch-site": "same-origin",
				"x-carr-csrf": "example",
			},
			body: JSON.stringify({
				...lender,
				idempotency_key: id(72),
				version: "a".repeat(64),
				answer: "wants_names",
			}),
		},
		{
			PARTNER_APP_ORIGIN: origin,
			PARTNER_AUTH_SECRET: secret,
			PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
			DATABASE: { connectionString: readerUrl },
			DATABASE_WRITER: { connectionString: writerUrl },
		},
	);
	assert.equal(response.status, 403);
	assert.deepEqual(await response.json(), { error: "read_only_session" });
	assert.equal((await db.query("select from deal_service_answer")).rowCount, 0);
	assert.equal((await db.query("select from save_receipt")).rowCount, 0);
});

test("book counts survive pagination and search sees roster firms", async (t) => {
	const { save, seed } = await teamScenario(t);
	const { get } = seatApi(save);
	await seed(`
		with added as (
			insert into deal (name,kind,owner_user_id)
			select 'More purchases ' || n,'purchase','${dell}' from generate_series(1,51) n
			returning id
		)
		insert into deal_phase_change (deal_id,phase,happened_at) select id,'research','2025-01-01' from added;
		insert into deal_party (deal_id,party_id,role) values ('${deal}','${avery}','lender');
	`);
	const args = "book?view=team&mode=seats&kind=lender&owner=dell";
	const first = teamBook.parse((await get(args))[1]);
	assert.equal(first.total, 53);
	assert.equal(first.groups[0]?.count, 53);
	assert.equal(first.groups[0]?.rows.length, 50);
	assert.ok(first.next_cursor);
	const second = teamBook.parse(
		(await get(`${args}&cursor=${encodeURIComponent(first.next_cursor)}`))[1],
	);
	assert.equal(second.total, 53);
	assert.equal(second.groups[0]?.count, 53);
	assert.equal(second.groups[0]?.rows.length, 3);
	assert.equal(second.next_cursor, null);
	assert.equal(
		new Set(
			[...first.groups, ...second.groups].flatMap((g) =>
				g.rows.map((row) => row.deal.id),
			),
		).size,
		53,
	);
	const search = teamBook.parse(
		(await get("book?view=team&mode=seats&q=first%20firm"))[1],
	);
	assert.deepEqual(
		search.groups.flatMap((group) => group.rows.map((row) => row.deal.id)),
		[deal],
	);
});

test("client answers use the service roster and later batches keep their originally recorded firms", async (t) => {
	const { save, seed } = await teamScenario(t);
	const { decision, answer, write } = seatApi(save);
	let current = await decision();
	assert.equal(
		(
			await write("seat-answer", current.version, {
				answer: "has_own",
				provider_party_id: avery,
			})
		)[0],
		422,
	);
	await seed(
		`insert into deal_party (deal_id,party_id,role) values ('${deal}','${avery}','lender')`,
	);
	current = await decision();
	assert.equal(
		(
			await write("seat-answer", current.version, {
				answer: "has_own",
				provider_party_id: avery,
			})
		)[0],
		200,
	);
	current = await decision();
	assert.equal(current.body.seat?.state, "has_own");
	assert.equal(current.body.seat?.provider?.id, avery);
	assert.equal((await answer(current.version, "declined"))[0], 200);
	current = await decision();
	assert.equal(current.body.seat?.state, "declined");
	assert.equal(current.body.seat?.provider, null);
	assert.equal(
		(
			await write("seat-choice", current.version, { provider_party_id: avery })
		)[0],
		409,
	);
	assert.equal((await answer(current.version, "wants_names"))[0], 200);
	current = await decision(`${onDeal}&exclude_firms=${f1}`);
	assert.equal(current.version, (await decision()).version);
	assert.equal(
		(
			await write("seat-offer", current.version, {
				provider_party_ids: [avery],
			})
		)[0],
		200,
	);
	const priorFirm = await decision();
	await seed(
		`update party_company set ended_on=${centralDay} where person_id='${avery}';`,
	);
	current = await decision();
	const [staleStatus, stale] = await write("seat-offer", priorFirm.version, {
		provider_party_ids: [avery],
	});
	assert.equal(staleStatus, 409);
	assert.equal(stale.current_version, current.version);
	assert.equal(
		(
			await write(
				"seat-offer",
				current.version,
				{ provider_party_ids: [avery] },
				"dell",
			)
		)[0],
		200,
	);
	current = await decision();
	assert.deepEqual(
		current.body.offers.map(({ offered_by, names }) => [
			offered_by,
			names[0]?.firm?.id ?? null,
		]),
		[
			["dell", null],
			["joe", f1],
		],
	);
});

test("seats with an unedited imported place report imported_place while ignoring placeholders and edited markets", async (t) => {
	const { save, seed } = await teamScenario(t);
	const { get, decision } = seatApi(save);
	const seatForOther = async () => {
		const [status, body] = await get("book?view=team&mode=seats&kind=lender");
		assert.equal(status, 200, JSON.stringify(body));
		return teamBook
			.parse(body)
			.groups.flatMap((g) => g.rows)
			.find((row) => row.deal.id === otherDeal);
	};

	await seed(
		`insert into imported_deal_board (deal_id, city) values ('${otherDeal}', 'Springfield');`,
	);
	const withPlace = await seatForOther();
	assert.equal(withPlace?.market, null);
	assert.equal(withPlace?.imported_place, "Springfield");
	const outsideDecision = await decision(`node=deal:${otherDeal}&context=deal`);
	assert.equal(outsideDecision.limit, "Outside our markets (Springfield)");
	assert.equal(outsideDecision.body.candidates?.people, 0);

	await seed(
		`update imported_deal_board set city = 'Market unspecified in source' where deal_id = '${otherDeal}';`,
	);
	const placeholderSeat = await seatForOther();
	assert.equal(placeholderSeat?.imported_place, undefined);
	assert.equal(
		(await decision(`node=deal:${otherDeal}&context=deal`)).limit,
		"Market unknown",
	);

	await seed(`
		update imported_deal_board set city = 'Springfield' where deal_id = '${otherDeal}';
		update deal set market_id = '${market}' where id = '${otherDeal}';
		update deal set market_id = null where id = '${otherDeal}';
	`);
	const editedSeat = await seatForOther();
	assert.equal(editedSeat?.imported_place, undefined);
	assert.equal(
		(await decision(`node=deal:${otherDeal}&context=deal`)).limit,
		"Market unknown",
	);
});
