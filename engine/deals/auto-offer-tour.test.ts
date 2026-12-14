import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import pg from "pg";
import { doorTest } from "../test-door.ts";

const mailCapture = { job: "mail_capture", for_user: "example" };
const evidence = "Offer and tour details for the example deal";

async function fixture(t: TestContext) {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const party = randomUUID();
	const deal = randomUUID();
	const [first, second] = [randomUUID(), randomUUID()];
	const activity_id = randomUUID();
	const unlinked = randomUUID();
	const meeting = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${party}', 'company', 'Example Company');
		insert into app_user (id, slug) values ('${owner}', 'example');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into role (slug, label) values ('landlord_rep', 'Landlord Representative'), ('client', 'Client');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${party}', 'landlord_rep');
		insert into property (id, address) values ('${first}', '1 Example Way'), ('${second}', '2 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${first}'), ('${deal}', '${second}');
		insert into activity (id, kind, happened_at) values
			('${activity_id}', 'email', '2026-09-03T02:00:00Z'),
			('${unlinked}', 'email', '2026-09-03T02:00:00Z'),
			('${meeting}', 'meeting', '2026-09-03T02:00:00Z');
		insert into email (activity_id, sender, subject, body, message_id) values
			('${activity_id}', 'sender@example.test', 'Example deal tour confirmation', '${evidence}', '<example-linked@example.test>'),
			('${unlinked}', 'sender@example.test', 'Example deal tour confirmation', '${evidence}', '<example-unlinked@example.test>');
		insert into email_mailbox (activity_id, user_id) values ('${activity_id}', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${deal}'), ('${meeting}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${unlinked}', '${party}');
	`);
	const source = () => ({
		idempotency_key: randomUUID(),
		activity_id,
		evidence,
	});
	const offer = () => ({
		...source(),
		property_id: first,
		from_party_id: party,
		from_role: "landlord_rep",
	});
	const tour = () => ({
		...source(),
		planned_on: "2026-09-04",
		stops: [{ property_id: first }],
	});
	const partner = { user: "example" };
	const review = `deals/${deal}/mail-changes`;
	const pending = async () => {
		const [status, result] = await save(partner, review, {}, "GET");
		assert.equal(status, 200, JSON.stringify(result));
		return result.changes as {
			id: string;
			version: string;
			evidence: string;
			differences: { label: string; before: string; after: string }[];
		}[];
	};
	const decide = (
		item: { id: string; version: string },
		action: string,
		key = randomUUID(),
	) =>
		save(partner, `${review}/${item.id}/decision`, {
			action,
			version: item.version,
			idempotency_key: key,
		});
	const path = (kind: string, id = deal) => `/jobs/deals/${id}/${kind}`;
	const postOffer = (fields: object = {}) =>
		save(mailCapture, path("auto-offers"), { ...offer(), ...fields });
	const postTour = (fields: object = {}) =>
		save(mailCapture, path("auto-tour-plans"), { ...tour(), ...fields });
	return {
		pending,
		decide,
		activity_id,
		owner,
		db,
		deal,
		party,
		first,
		second,
		unlinked,
		meeting,
		save,
		path,
		offer,
		tour,
		postOffer,
		postTour,
	};
}

test("both saves require mail capture for a mailbox and ground the email on the deal", async (t) => {
	const { save, path, offer, tour, unlinked, meeting } = await fixture(t);
	for (const [kind, request] of [
		["auto-offers", offer()],
		["auto-tour-plans", tour()],
	] as const) {
		for (const caller of [
			{ job: "old_system", for_user: "example" },
			{ job: "mail_capture" },
		]) {
			const [status] = await save(caller, path(kind), request);
			assert.equal(status, 403, kind);
		}
		assert.equal(
			(await save(mailCapture, path(kind, randomUUID()), request))[0],
			404,
		);
		for (const [fields, error] of [
			[{ activity_id: unlinked }, "email_not_on_deal"],
			[{ activity_id: meeting }, "email_not_on_deal"],
			[{ evidence: "This sentence was invented." }, "evidence_not_in_email"],
		] as const) {
			const [status, body] = await save(mailCapture, path(kind), {
				...request,
				...fields,
			});
			assert.equal(status, 422, JSON.stringify(body));
			assert.equal(body.error, error);
		}
	}
});

test("offers validate their property, party, dates, and numeric terms", async (t) => {
	const { db, deal, first, party, postOffer } = await fixture(t);
	await db.query(
		`insert into offer (deal_id, property_id, from_party_id, from_role, round, offered_at)
		 values ($1, $2, $3, 'landlord_rep', 3, '2026-09-01T12:00:00Z')`,
		[deal, first, party],
	);
	for (const fields of [
		{ property_id: randomUUID() },
		{ from_party_id: randomUUID() },
		{ from_role: "client" },
		{ answers_round: 2 },
		{ answers_round: 4 },
	]) {
		const [status, body] = await postOffer(fields);
		assert.equal(status, 422, JSON.stringify(body));
		assert.equal(
			body.error,
			"property_id" in fields
				? "property_not_on_deal"
				: "answers_round" in fields
					? "invalid_answers_round"
					: "party_not_on_deal",
		);
	}
	for (const fields of [
		{ commencement_on: "2026-10-01", commencement_days_after_delivery: 0 },
		{ expires_on: "2026-02-30" },
		{ offered_at: "2026-09-03T02:00:00" },
		{ rent_per_sf_yr: "" },
		{ rent_per_sf_yr: 100000000 },
		{ escalation_pct: -1 },
		{ status: "unknown" },
		{ import_source: "example" },
		{ idempotency_key: "invalid" },
	]) {
		const [status, body] = await postOffer(fields);
		assert.equal(status, 400, JSON.stringify(body));
	}
});

test("offers replay, increment rounds and require verification of reported acceptance", async (t) => {
	const { db, deal, party, first, offer, postOffer, pending, decide } =
		await fixture(t);
	const request = {
		...offer(),
		evidence: `  ${evidence}  `,
		rent_per_sf_yr: "23.75",
		nnn_per_sf_yr: 4,
		term_months: 36,
		ti_per_sf: 10,
		free_rent_months: 1.5,
		escalation_pct: 2.25,
		commencement_days_after_delivery: 0,
		other_terms: "  Example option  ",
	};
	const [saved, original] = await postOffer(request);
	assert.equal(saved, 200, JSON.stringify(original));
	assert.partialDeepStrictEqual(original, {
		status: "saved",
		deal_id: deal,
		round: 1,
	});
	assert.deepEqual(await postOffer(request), [
		200,
		{ ...original, replayed: true },
	]);
	assert.deepEqual(
		await postOffer({
			...request,
			idempotency_key: randomUUID(),
			rent_per_sf_yr: 23.75,
		}),
		[200, { ...original, status: "already_present" }],
	);

	const [reported, held] = await postOffer({
		status: "accepted",
		answers_round: 1,
		offered_at: "2026-09-03T05:00Z",
		expires_on: "2026-09-15",
		commencement_on: "2026-10-01",
	});
	assert.equal(reported, 200, JSON.stringify(held));
	assert.equal(held.status, "pending");
	const [report] = await pending();
	assert.ok(report);
	assert.equal(
		(await db.query("select * from offer where status='accepted'")).rowCount,
		0,
	);
	const [accepted, second] = await decide(report, "round");
	assert.equal(accepted, 200, JSON.stringify(second));
	assert.partialDeepStrictEqual(second, {
		status: "saved",
		deal_id: deal,
		round: 2,
	});
	await postOffer({
		status: "accepted",
		offered_at: "2026-09-04T05:00:00Z",
	});
	const [other] = await pending();
	assert.ok(other);
	const [conflict, refused] = await decide(other, "round");
	assert.equal(conflict, 409, JSON.stringify(refused));
	assert.equal(refused.error, "accepted_offer_already_exists");
	const { rows } = await db.query(
		`
		select id, round, status, property_id, from_party_id, offered_at, answers_round, expires_on::text,
			rent_per_sf_yr, nnn_per_sf_yr, term_months, ti_per_sf, free_rent_months, escalation_pct,
			commencement_on::text, commencement_days_after_delivery, other_terms
		from offer where deal_id = $1 order by round
	`,
		[deal],
	);
	assert.partialDeepStrictEqual(rows, [
		{
			id: original.offer_id,
			round: 1,
			status: "open",
			property_id: first,
			from_party_id: party,
			offered_at: new Date("2026-09-03T02:00:00Z"),
			answers_round: null,
			rent_per_sf_yr: "23.75",
			nnn_per_sf_yr: "4.00",
			term_months: 36,
			ti_per_sf: "10.00",
			free_rent_months: "1.5",
			escalation_pct: "2.25",
			commencement_days_after_delivery: 0,
			other_terms: "Example option",
		},
		{
			id: second.offer_id,
			round: 2,
			status: "accepted",
			answers_round: 1,
			expires_on: "2026-09-15",
			commencement_on: "2026-10-01",
		},
	]);
});

test("tours validate the itinerary and create ordered stops without replacing an active plan", async (t) => {
	const { db, deal, first, second, tour, postTour } = await fixture(t);
	for (const fields of [
		{ planned_on: "0000-09-04" },
		{ planned_on: "2026-02-29" },
		{ planned_start_time: "24:00" },
		{ stops: [] },
		{ stops: [{ property_id: first }, { property_id: first }] },
		{ stops: [{ property_id: second, planned_start_time: "9:30" }] },
	]) {
		const [status, body] = await postTour(fields);
		assert.equal(status, 400, JSON.stringify(body));
	}
	const [refusal, body] = await postTour({
		stops: [{ property_id: first }, { property_id: randomUUID() }],
	});
	assert.equal(refusal, 422, JSON.stringify(body));
	assert.equal(body.error, "property_not_on_deal");
	const request = {
		...tour(),
		evidence: "Example deal tour confirmation",
		planned_start_time: "09:00",
		notes: "  Meet at the example lobby.  ",
		stops: [
			{ property_id: second, planned_start_time: "09:00" },
			{ property_id: first },
		],
	};
	const [saved, original] = await postTour(request);
	assert.equal(saved, 200, JSON.stringify(original));
	assert.partialDeepStrictEqual(original, {
		status: "saved",
		deal_id: deal,
		stop_count: 2,
	});
	assert.deepEqual(await postTour(request), [
		200,
		{ ...original, replayed: true },
	]);
	assert.deepEqual(
		await postTour({ ...request, idempotency_key: randomUUID() }),
		[
			200,
			{
				status: "already_present",
				deal_id: deal,
				tour_plan_id: original.tour_plan_id,
			},
		],
	);
	const { rows } = await db.query(
		`
		select t.planned_on::text, t.planned_start_time, t.notes,
			s.property_id, s.position, s.planned_start_time as stop_time
		from tour_plan t join tour_stop s on s.tour_plan_id = t.id
		where t.deal_id = $1 order by s.position
	`,
		[deal],
	);
	assert.deepEqual(rows, [
		{
			planned_on: "2026-09-04",
			planned_start_time: "09:00",
			notes: "Meet at the example lobby.",
			property_id: second,
			position: 1,
			stop_time: "09:00",
		},
		{
			planned_on: "2026-09-04",
			planned_start_time: "09:00",
			notes: "Meet at the example lobby.",
			property_id: first,
			position: 2,
			stop_time: null,
		},
	]);
	await db.query("update tour_plan set cancelled_at = now() where id = $1", [
		original.tour_plan_id,
	]);
	const [rescheduled, replacement] = await postTour();
	assert.equal(rescheduled, 200, JSON.stringify(replacement));
	assert.equal(replacement.status, "saved");
	assert.notEqual(replacement.tour_plan_id, original.tour_plan_id);
});

test("concurrent mail saves assign each new offer a round and create only one tour per day", async (t) => {
	const { postOffer, postTour, second } = await fixture(t);
	const offers = await Promise.all([
		postOffer(),
		postOffer({ property_id: second }),
	]);
	assert.deepEqual(
		offers.map(([status]) => status),
		[200, 200],
	);
	assert.deepEqual(offers.map(([, answer]) => answer.round).sort(), [1, 2]);
	const tours = await Promise.all([postTour(), postTour()]);
	assert.deepEqual(
		tours.map(([status]) => status),
		[200, 200],
	);
	assert.deepEqual(tours.map(([, answer]) => answer.status).sort(), [
		"already_present",
		"saved",
	]);
	assert.equal(tours[0]?.[1].tour_plan_id, tours[1]?.[1].tour_plan_id);
});

test("a changed counter is held once for the mailbox partner, then appends without changing the first round", async (t) => {
	const { db, deal, unlinked, postOffer, pending, decide } = await fixture(t);
	await db.query(
		"insert into activity_about(activity_id,deal_id) values ($1,$2)",
		[unlinked, deal],
	);
	const [saved] = await postOffer({ rent_per_sf_yr: 30 });
	assert.equal(saved, 200);
	const [, corroboration] = await postOffer({
		activity_id: unlinked,
		rent_per_sf_yr: "30.00",
	});
	assert.equal(corroboration.status, "already_present");
	assert.equal(
		(
			await db.query(
				"select 1 from deal_mail_change where decision = 'duplicate' and activity_id=$1",
				[unlinked],
			)
		).rowCount,
		1,
	);
	const counter = {
		activity_id: unlinked,
		rent_per_sf_yr: 28,
		expires_on: "2026-09-07",
	};
	const attempts = await Promise.all([postOffer(counter), postOffer(counter)]);
	for (const [status, answer] of attempts) {
		assert.equal(status, 200, JSON.stringify(answer));
		assert.equal(answer.status, "pending");
	}
	assert.deepEqual(await pending(), []);
	await db.query(
		"insert into email_mailbox(activity_id,user_id) select $1,id from app_user where slug='example'",
		[unlinked],
	);
	const rows = await pending();
	assert.equal(rows.length, 1);
	const change = rows[0];
	assert.ok(change);
	assert.equal(change.evidence, evidence);
	assert.ok(
		change.differences.some((d) => d.before === "30" && d.after === "28"),
	);
	const key = randomUUID();
	const [status, answer] = await decide(change, "round", key);
	assert.equal(status, 200, JSON.stringify(answer));
	assert.deepEqual(await decide(change, "round", key), [
		200,
		{ ...answer, replayed: true },
	]);
	assert.equal((await decide(change, "dismiss"))[0], 409);
	assert.deepEqual(await pending(), []);
	assert.deepEqual(
		(
			await db.query(
				"select round, rent_per_sf_yr::int as rent, status from offer order by round",
			)
		).rows,
		[
			{ round: 1, rent: 30, status: "open" },
			{ round: 2, rent: 28, status: "open" },
		],
	);
	assert.deepEqual((await db.query("select status from critical_date")).rows, [
		{ status: "proposed" },
	]);
	assert.equal((await postOffer(counter))[1].status, "already_present");
});
test("a same-day counter back to an earlier round's terms is reviewed against the latest round", async (t) => {
	const { db, deal, owner, postOffer, pending, decide } = await fixture(t);
	const [latest, returned] = [randomUUID(), randomUUID()];
	await db.query(`
		insert into activity (id, kind, happened_at) values
			('${latest}', 'email', '2026-09-03T03:00:00Z'), ('${returned}', 'email', '2026-09-03T04:00:00Z');
		insert into email (activity_id, sender, subject, body, message_id) values
			('${latest}', 'sender@example.test', 'Example counter', '${evidence}', '<example-latest@example.test>'),
			('${returned}', 'sender@example.test', 'Example counter', '${evidence}', '<example-returned@example.test>');
		insert into email_mailbox (activity_id, user_id) values ('${latest}', '${owner}'), ('${returned}', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${latest}', '${deal}'), ('${returned}', '${deal}');
	`);
	assert.equal((await postOffer({ rent_per_sf_yr: 30 }))[1].status, "saved");
	assert.equal(
		(await postOffer({ activity_id: latest, rent_per_sf_yr: 28 }))[1].status,
		"pending",
	);
	const [counter] = await pending();
	assert.ok(counter);
	assert.equal((await decide(counter, "round"))[0], 200);
	const back = { activity_id: returned, rent_per_sf_yr: 30 };
	assert.equal((await postOffer(back))[1].status, "pending");
	const [change] = await pending();
	assert.ok(change);
	assert.ok(
		change.differences.some((d) => d.before === "28" && d.after === "30"),
		JSON.stringify(change.differences),
	);
	const [status, answer] = await decide(change, "round");
	assert.equal(status, 200, JSON.stringify(answer));
	assert.equal(answer.round, 3);
	assert.deepEqual((await postOffer(back))[1], {
		...answer,
		status: "already_present",
	});
	assert.deepEqual(
		(
			await db.query(
				"select round, rent_per_sf_yr::int as rent from offer order by round",
			)
		).rows,
		[
			{ round: 1, rent: 30 },
			{ round: 2, rent: 28 },
			{ round: 3, rent: 30 },
		],
	);
	assert.deepEqual(
		(
			await db.query(
				"select decision from deal_mail_change where activity_id = $1",
				[returned],
			)
		).rows,
		[{ decision: "round" }],
	);
});
test("reordered stops require review and edits invalidate a pending choice", async (t) => {
	const { db, first, second, postTour, pending, decide } = await fixture(t);
	const stops = [{ property_id: first }, { property_id: second }];
	const [, original] = await postTour({ stops });
	const edit = { stops: stops.toReversed(), planned_start_time: "10:30" };
	assert.equal((await postTour(edit))[1].status, "pending");
	const [change] = await pending();
	assert.ok(change);
	assert.ok(
		change.differences.some(
			(row) =>
				row.before.includes("1 Example Way") &&
				row.after.includes("2 Example Way"),
		),
	);
	await db.query("update tour_plan set notes='New instructions' where id=$1", [
		original.tour_plan_id,
	]);
	assert.equal((await decide(change, "replace"))[0], 409);
	const [fresh] = await pending();
	assert.ok(fresh);
	assert.notEqual(change.version, fresh.version);
	const [status, answer] = await decide(fresh, "replace");
	assert.equal(status, 200, JSON.stringify(answer));
	assert.deepEqual(
		(await db.query("select property_id from tour_stop order by position"))
			.rows,
		edit.stops,
	);
	assert.equal(
		(await db.query("select notes from tour_plan")).rows[0].notes,
		"New instructions",
	);
	assert.deepEqual(await pending(), []);
});
test("a dismissed same-day tour remains dismissed on replay and a genuinely separate tour can be added", async (t) => {
	const { postTour, pending, decide, db } = await fixture(t);
	await postTour();
	const change = { planned_start_time: "14:00" };
	await postTour(change);
	const [item] = await pending();
	assert.ok(item);
	assert.equal((await decide(item, "dismiss"))[0], 200);
	await postTour(change);
	assert.deepEqual(await pending(), []);
	await postTour({ planned_start_time: "15:00" });
	const [later] = await pending();
	assert.ok(later);
	assert.equal((await decide(later, "separate"))[0], 200);
	assert.equal((await db.query("select * from tour_plan")).rowCount, 2);
});

const quoted = "Lease term: seventy-two (72) months at $24.50 per SF per year.";
async function attachFile(
	t: Awaited<ReturnType<typeof fixture>>,
	activity = t.activity_id,
	{ sha = "a".repeat(64), bucket = "deal_documents" } = {},
) {
	const id = randomUUID();
	await t.db.query(`set engine.job = 'old_system';
		insert into document_kind (slug, label) values ('loi', 'LOI') on conflict do nothing`);
	await t.db.query(
		`insert into document (id, name, r2_key, r2_bucket, deal_id, kind, content_type, sha256, bytes)
		values ($1, 'Example LOI.pdf', $2, $3, $4, 'loi', 'application/pdf', $5, 1200)`,
		[id, `sha256/${sha}/${id}`, bucket, t.deal, sha],
	);
	await t.db.query(
		"insert into email_document (email_activity_id, document_id) values ($1, $2)",
		[activity, id],
	);
	await t.db.query(
		`insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version,
			text_format_version, status, pages)
		values ($1, $2, now(), 'pdf_text', '1', '1', 'produced', array['Cover page', $3])`,
		[id, t.deal, quoted],
	);
	return id;
}
const fileTerm = (
	document_id: string,
	field: string,
	value: number,
	quote: string,
) => ({
	field,
	value,
	document_id,
	page: 2,
	quote,
});

test("email and attached file terms that disagree stay side by side until a partner chooses", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	const [status, held] = await f.postOffer({
		status: "open",
		term_months: 60,
		rent_per_sf_yr: 25,
		attachment_terms: [
			fileTerm(document, "term_months", 72, "seventy-two (72) months"),
			fileTerm(document, "rent_per_sf_yr", 24.5, "$24.50 per SF"),
		],
	});
	assert.equal(status, 200, JSON.stringify(held));
	assert.equal(held.status, "pending");
	assert.equal((await f.db.query("select 1 from offer")).rowCount, 0);
	const [change] = await f.pending();
	assert.ok(change);
	assert.partialDeepStrictEqual(change, {
		disputed: ["term_months", "rent_per_sf_yr"],
		sources: [
			{
				field: "term_months",
				label: "Term (months)",
				email: "60",
				file: "72",
				document_name: "Example LOI.pdf",
				version: 1,
				page: 2,
				quote: "seventy-two (72) months",
				disputed: true,
			},
			{ field: "rent_per_sf_yr", email: "25", file: "24.5", disputed: true },
		],
	});
	const choose = (use: object) =>
		f.save(
			{ user: "example" },
			`deals/${f.deal}/mail-changes/${change.id}/decision`,
			{
				action: "round",
				version: change.version,
				idempotency_key: randomUUID(),
				use,
			},
		);
	for (const [use, code, error] of [
		[{}, 409, "source_choice_required"],
		[{ term_months: "file" }, 409, "source_choice_required"],
		[
			{ term_months: "file", rent_per_sf_yr: "email", nnn_per_sf_yr: "file" },
			422,
			"source_choice_not_disputed",
		],
	] as const) {
		const [status, refused] = await choose(use);
		assert.equal(status, code, JSON.stringify(refused));
		assert.equal(refused.error, error);
	}
	assert.equal((await f.db.query("select 1 from offer")).rowCount, 0);

	const [chosen, filed] = await choose({
		term_months: "file",
		rent_per_sf_yr: "email",
	});
	assert.equal(chosen, 200, JSON.stringify(filed));
	assert.deepEqual(
		(
			await f.db.query(
				`select o.round, o.term_months, o.rent_per_sf_yr::text as rent, od.document_id
				from offer o join offer_document od on od.offer_id = o.id`,
			)
		).rows,
		[{ round: 1, term_months: 72, rent: "25.00", document_id: document }],
	);
	const { rows } = await f.db.query("select report from deal_mail_change");
	assert.equal(rows[0].report.term_months, 60);
	assert.equal(rows[0].report.attachment_terms[0].value, 72);
});

test("file terms are grounded on the email's attachment, an exact page and an explicit status", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	const elsewhere = await attachFile(f, f.unlinked, { sha: "b".repeat(64) });
	const term = fileTerm(document, "term_months", 72, "seventy-two (72) months");
	for (const [fields, status, error] of [
		[{ attachment_terms: [term] }, 400, "invalid_field_value"],
		[
			{
				status: "open",
				attachment_terms: [{ ...term, quote: "months at $24.50" }],
			},
			400,
			"invalid_field_value",
		],
		[
			{
				status: "open",
				attachment_terms: [fileTerm(document, "rent_per_sf_yr", 24, "$24")],
			},
			422,
			"quote_not_on_page",
		],
		[
			{
				status: "open",
				attachment_terms: [fileTerm(document, "rent_per_sf_yr", 24, "$24.")],
			},
			422,
			"quote_not_on_page",
		],
		[
			{
				status: "open",
				attachment_terms: [
					fileTerm(document, "rent_per_sf_yr", 0.5, ".50 per SF"),
				],
			},
			422,
			"quote_not_on_page",
		],
		[
			{ status: "open", attachment_terms: [{ ...term, page: 1 }] },
			422,
			"quote_not_on_page",
		],
		[
			{ status: "open", attachment_terms: [{ ...term, page: 3 }] },
			422,
			"quote_not_on_page",
		],
		[
			{
				status: "open",
				attachment_terms: [{ ...term, document_id: elsewhere }],
			},
			422,
			"file_not_on_email",
		],
		[
			{ status: "open", attachment_terms: [term, term] },
			400,
			"invalid_field_value",
		],
	] as const) {
		const [code, body] = await f.postOffer(fields);
		assert.equal(code, status, JSON.stringify([fields, body]));
		assert.equal(body.error, error);
	}
	const [code, saved] = await f.postOffer({
		status: "open",
		attachment_terms: [term],
	});
	assert.equal(code, 200, JSON.stringify(saved));
	assert.equal(saved.status, "saved");
	assert.deepEqual(
		(
			await f.db.query(
				"select term_months, (select count(*)::int from offer_document) as files from offer",
			)
		).rows,
		[{ term_months: 72, files: 1 }],
	);
});

test("a reported acceptance with file terms waits for the partner and never files a second acceptance", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	const accepted = {
		status: "accepted",
		term_months: 72,
		attachment_terms: [fileTerm(document, "term_months", 72, "(72) months")],
	};
	const [, held] = await f.postOffer(accepted);
	assert.equal(held.status, "pending");
	assert.equal((await f.db.query("select 1 from offer")).rowCount, 0);
	const [change] = await f.pending();
	assert.ok(change);
	assert.partialDeepStrictEqual(change, {
		reported_acceptance: true,
		disputed: [],
	});
	assert.equal((await f.decide(change, "round"))[0], 200);
	assert.equal(
		(await f.db.query("select 1 from offer where status = 'accepted'"))
			.rowCount,
		1,
	);
});

test("the same file processed again never adds a round", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	const report = {
		status: "open",
		attachment_terms: [fileTerm(document, "term_months", 72, "(72) months")],
	};
	const [, first] = await f.postOffer(report);
	assert.equal(first.status, "saved");
	assert.equal((await f.postOffer(report))[1].status, "already_present");

	await f.db.query(
		"insert into activity_about(activity_id,deal_id) values ($1,$2)",
		[f.unlinked, f.deal],
	);
	await f.db.query(
		"insert into email_mailbox(activity_id,user_id) select $1,id from app_user where slug='example'",
		[f.unlinked],
	);
	const copy = await attachFile(f, f.unlinked, { bucket: "post_media" });
	const [status, later] = await f.postOffer({
		activity_id: f.unlinked,
		offered_at: "2026-09-10T15:00:00Z",
		status: "open",
		attachment_terms: [fileTerm(copy, "term_months", 72, "(72) months")],
	});
	assert.equal(status, 200, JSON.stringify(later));
	assert.equal(later.status, "pending");
	const [change] = await f.pending();
	assert.ok(change);
	assert.partialDeepStrictEqual(change, {
		file_round: 1,
		actions: ["dismiss"],
	});
	const [refused, body] = await f.decide(change, "round");
	assert.equal(refused, 409, JSON.stringify(body));
	assert.equal(body.error, "version_conflict");
	assert.deepEqual((await f.db.query("select round, status from offer")).rows, [
		{ round: 1, status: "open" },
	]);
});

async function extract(
	t: Awaited<ReturnType<typeof fixture>>,
	document: string,
	version: string,
	pages: string[],
) {
	await t.db.query(
		`insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version,
			text_format_version, status, pages)
		values ($1, $2, now() + make_interval(mins => $3::int), 'pdf_text', $3, '1',
			case when cardinality($4::text[]) = 0 then 'no_text' else 'produced' end, $4)`,
		[document, t.deal, version, pages],
	);
}

test("disputed terms leave the field changes and wait on the file's latest reading", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	await f.postOffer({
		status: "open",
		term_months: 60,
		attachment_terms: [fileTerm(document, "term_months", 72, "(72) months")],
	});
	const [change] = await f.pending();
	assert.ok(change);
	assert.deepEqual(
		change.differences.filter(({ label }) => label === "Term (months)"),
		[],
	);
	const fileIt = () =>
		f.save(
			{ user: "example" },
			`deals/${f.deal}/mail-changes/${change.id}/decision`,
			{
				action: "round",
				version: change.version,
				idempotency_key: randomUUID(),
				use: { term_months: "file" },
			},
		);
	for (const [version, pages] of [
		["2", []],
		["3", ["Cover page", "Lease term: sixty (60) months."]],
	] as const) {
		await extract(f, document, version, [...pages]);
		const [status, body] = await fileIt();
		assert.equal(status, 422, JSON.stringify([version, body]));
		assert.equal(body.error, "quote_not_on_page");
		assert.equal((await f.db.query("select 1 from offer")).rowCount, 0);
	}
	await extract(f, document, "4", ["Cover page", quoted]);
	const [status, body] = await fileIt();
	assert.equal(status, 200, JSON.stringify(body));
	assert.deepEqual((await f.db.query("select term_months from offer")).rows, [
		{ term_months: 72 },
	]);
});

test("a file value the offer cannot store exactly is refused, never rounded", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	await extract(f, document, "2", ["Cover page", "Free rent: 1.25 months."]);
	const [status, body] = await f.postOffer({
		status: "open",
		attachment_terms: [
			fileTerm(document, "free_rent_months", 1.25, "1.25 months"),
		],
	});
	assert.equal(status, 400, JSON.stringify(body));
	assert.equal(body.error, "invalid_field_value");
	assert.equal((await f.db.query("select 1 from offer")).rowCount, 0);
});

test("a file confirming a filed round belongs to it, so a later reading adds no round", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	const [, first] = await f.postOffer({ status: "open", term_months: 72 });
	assert.equal(first.status, "saved");
	const read = {
		status: "open",
		attachment_terms: [fileTerm(document, "term_months", 72, "(72) months")],
	};
	const [, confirmed] = await f.postOffer({ ...read, term_months: 72 });
	assert.equal(confirmed.status, "already_present", JSON.stringify(confirmed));
	assert.deepEqual(
		(await f.db.query("select offer_id, document_id from offer_document")).rows,
		[{ offer_id: first.offer_id, document_id: document }],
	);
	const [, later] = await f.postOffer({
		...read,
		offered_at: "2026-09-10T15:00:00Z",
	});
	assert.equal(later.status, "pending", JSON.stringify(later));
	assert.equal((await f.db.query("select 1 from offer")).rowCount, 1);
});

test("a pending file report costs the review no more reads than an email report", async (t) => {
	const f = await fixture(t);
	await f.db.query(
		"insert into activity_about(activity_id,deal_id) values ($1,$2)",
		[f.unlinked, f.deal],
	);
	await f.db.query(
		"insert into email_mailbox(activity_id,user_id) select $1,id from app_user where slug='example'",
		[f.unlinked],
	);
	const reads = async () => {
		const query = t.mock.method(pg.Client.prototype, "query");
		try {
			await f.pending();
			return query.mock.callCount();
		} finally {
			query.mock.restore();
		}
	};
	assert.equal((await f.postOffer({ rent_per_sf_yr: 30 }))[1].status, "saved");
	assert.equal(
		(await f.postOffer({ rent_per_sf_yr: 28 }))[1].status,
		"pending",
	);
	const one = await reads();
	await f.postOffer({ activity_id: f.unlinked, rent_per_sf_yr: 27 });
	const two = await reads();
	const document = await attachFile(f);
	const [, held] = await f.postOffer({
		status: "open",
		term_months: 60,
		attachment_terms: [fileTerm(document, "term_months", 72, "(72) months")],
	});
	assert.equal(held.status, "pending");
	assert.equal((await f.pending()).length, 3);
	assert.equal((await reads()) - two, two - one);
});

test("while a term is disputed, the review compares the file's other terms with the filed round", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	await f.postOffer({ status: "open", term_months: 48, rent_per_sf_yr: 20 });
	const [, held] = await f.postOffer({
		status: "open",
		term_months: 60,
		attachment_terms: [
			fileTerm(document, "term_months", 72, "(72) months"),
			fileTerm(document, "rent_per_sf_yr", 24.5, "$24.50 per SF"),
		],
	});
	assert.equal(held.status, "pending");
	const [change] = await f.pending();
	assert.ok(change);
	assert.partialDeepStrictEqual(change, { disputed: ["term_months"] });
	const rent = change.differences.find(
		({ label }) => label === "Rent ($/sf/year)",
	);
	assert.ok(rent);
	assert.deepEqual(rent, {
		label: "Rent ($/sf/year)",
		before: "20",
		after: "24.5",
	});
	const [status, body] = await f.save(
		{ user: "example" },
		`deals/${f.deal}/mail-changes/${change.id}/decision`,
		{
			action: "round",
			version: change.version,
			idempotency_key: randomUUID(),
			use: { term_months: "file" },
		},
	);
	assert.equal(status, 200, JSON.stringify(body));
	const { rows } = await f.db.query(
		"select term_months, rent_per_sf_yr::float as rent from offer where round = 2",
	);
	assert.deepEqual(rows, [{ term_months: 72, rent: Number(rent.after) }]);
});

test("a quote must hold every number it touches whole", async (t) => {
	const f = await fixture(t);
	const document = await attachFile(f);
	await extract(f, document, "2", [
		"Cover page",
		"Rent $.50 per SF. Suite of 1,000 SF. Rent is $24. Tenant pays utilities.",
	]);
	for (const [field, value, quote] of [
		["rent_per_sf_yr", 50, "50 per SF"],
		["ti_per_sf", 1, "1,"],
		["ti_per_sf", 10, "1,0"],
		["ti_per_sf", 0, "000 SF"],
	] as const) {
		const [status, body] = await f.postOffer({
			status: "open",
			attachment_terms: [fileTerm(document, field, value, quote)],
		});
		assert.equal(status, 422, JSON.stringify([quote, body]));
		assert.equal(body.error, "quote_not_on_page");
	}
	const [status, saved] = await f.postOffer({
		status: "open",
		attachment_terms: [
			fileTerm(document, "rent_per_sf_yr", 24, "$24"),
			fileTerm(document, "nnn_per_sf_yr", 0.5, "$.50 per SF"),
			fileTerm(document, "ti_per_sf", 1000, "1,000 SF"),
		],
	});
	assert.equal(status, 200, JSON.stringify(saved));
	assert.deepEqual(
		(
			await f.db.query(
				"select rent_per_sf_yr::text as rent, nnn_per_sf_yr::text as nnn, ti_per_sf::text as ti from offer",
			)
		).rows,
		[{ rent: "24.00", nnn: "0.50", ti: "1000.00" }],
	);
});
