import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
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
	const path = (kind: string, id = deal) => `/jobs/deals/${id}/${kind}`;
	const postOffer = (fields: object = {}) =>
		save(mailCapture, path("auto-offers"), { ...offer(), ...fields });
	const postTour = (fields: object = {}) =>
		save(mailCapture, path("auto-tour-plans"), { ...tour(), ...fields });
	return {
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

test("offers increment rounds, replay, and preserve same-day and accepted offers", async (t) => {
	const { db, deal, party, first, offer, postOffer } = await fixture(t);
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
			offered_at: "2026-09-02T17:00:00-05:00",
			rent_per_sf_yr: 99,
		}),
		[200, { ...original, status: "already_present" }],
	);

	const [accepted, second] = await postOffer({
		status: "accepted",
		answers_round: 1,
		offered_at: "2026-09-03T05:00Z",
		expires_on: "2026-09-15",
		commencement_on: "2026-10-01",
	});
	assert.equal(accepted, 200, JSON.stringify(second));
	assert.partialDeepStrictEqual(second, {
		status: "saved",
		deal_id: deal,
		round: 2,
	});
	const [conflict, refused] = await postOffer({
		status: "accepted",
		offered_at: "2026-09-04T05:00:00Z",
	});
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
	assert.deepEqual(await postTour({ notes: "A replacement" }), [
		200,
		{
			status: "already_present",
			deal_id: deal,
			tour_plan_id: original.tour_plan_id,
		},
	]);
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
