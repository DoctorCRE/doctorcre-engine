import assert from "node:assert/strict";
import test from "node:test";
import { laneCFixture } from "./uploads.test-support.ts";

const post = (body: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

type Published = { tour_revision_id: string };
type Listing = { tours: { id: string; responses: unknown[] }[] };

test("TR-4 and TR-5 pin a whole-tour answer, show it to co-contacts, and reject a replaced revision without writes", async (t) => {
	const f = await laneCFixture(t);
	const page = `/deals/${f.deal}/tours`;
	const publish = (note: string) =>
		f.partner(
			`tours/${f.plan}/publish`,
			post({
				time_zone: "America/Chicago",
				stops: { "1": { suite: "Suite 4", note } },
			}),
		);
	const initial = await publish("Check in at the lobby");
	assert.equal(initial.status, 201);
	const first = await initial.json<Published>();
	const answer = (revision: string, response: string) =>
		f.client(
			`${page}/${f.plan}/response`,
			post({
				tour_revision_id: revision,
				response,
				note: "Example response",
				stop_notes: { "1": "Can we start later?" },
			}),
		);
	assert.equal(
		(await answer(first.tour_revision_id, "needs_reschedule")).status,
		200,
	);
	assert.equal(
		(await answer(first.tour_revision_id, "needs_reschedule")).status,
		200,
	);
	const coContact = await (await f.client(page, {}, "other")).json<Listing>();
	assert.deepEqual(coContact.tours[0]?.responses, [
		{
			tour_revision_id: first.tour_revision_id,
			author: "Example client",
			mine: false,
			response: "needs_reschedule",
			note: "Example response",
			stop_notes: { "1": "Can we start later?" },
		},
	]);

	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update tour_stop set planned_start_time = '10:45' where tour_plan_id = $1",
		[f.plan],
	);
	await f.db.query("commit");
	const next = await publish("Meet at the side door");
	assert.equal(next.status, 201);
	const updated = await next.json<Published>();
	const stale = await answer(first.tour_revision_id, "confirmed");
	assert.equal(stale.status, 409);
	const body = await stale.json<{
		error: string;
		message: string;
		current: { id: string };
	}>();
	assert.equal(body.error, "stale_revision");
	assert.equal(body.message, "Tour changed — please confirm again");
	assert.equal(body.current.id, updated.tour_revision_id);
	const browser = await f.client(`${page}/${f.plan}/response`, {
		method: "POST",
		headers: { Accept: "text/html" },
		body: new URLSearchParams({
			tour_revision_id: first.tour_revision_id,
			response: "confirmed",
		}),
	});
	assert.equal(browser.status, 409);
	const html = await browser.text();
	assert.match(html, /Tour changed — please confirm again/);
	assert.match(html, /10:45/);
	assert.doesNotMatch(html, /09:30|Private itinerary text/);
	assert.deepEqual(
		(await f.db.query("select response from portal_tour_response")).rows,
		[{ response: "needs_reschedule" }],
	);
	assert.deepEqual(
		(await f.db.query("select planned_start_time from tour_plan")).rows,
		[{ planned_start_time: "08:30" }],
	);
	assert.deepEqual(
		(await f.db.query("select kind, what from home_update")).rows,
		[
			{
				kind: "tour_feedback",
				what: "Needs to reschedule the tour — Example response (Stop 1: Can we start later?)",
			},
		],
	);
	const current = await (await f.client(page)).json<Listing>();
	assert.equal(current.tours.length, 1);
	assert.equal(current.tours[0]?.id, updated.tour_revision_id);
	assert.deepEqual(current.tours[0]?.responses, []);
});

test("one respondent accepts while another declines the scheduled time, and only the edited invitation needs reconfirmation", async (t) => {
	const f = await laneCFixture(t);
	const page = `/deals/${f.deal}/tours`;
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ($1, $2, 2, '11:00')",
		[f.plan, f.property],
	);
	await f.db.query("commit");
	const publish = () =>
		f.partner(
			`tours/${f.plan}/publish`,
			post({ time_zone: "America/Chicago" }),
		);
	const first = await (await publish()).json<Published>();
	const answer = (response: string, who?: "other") =>
		f.client(
			`${page}/${f.plan}/response`,
			post({
				tour_revision_id: first.tour_revision_id,
				response,
			}),
			who,
		);
	assert.equal((await answer("confirmed")).status, 200);
	assert.equal((await answer("needs_reschedule", "other")).status, 200);
	const original = await (await f.client(page)).json<Listing>();
	assert.deepEqual(original.tours[0]?.responses, [
		{
			tour_revision_id: first.tour_revision_id,
			author: "Example client",
			mine: true,
			response: "confirmed",
			note: null,
			stop_notes: {},
		},
		{
			tour_revision_id: first.tour_revision_id,
			author: "Example co-contact",
			mine: false,
			response: "needs_reschedule",
			note: null,
			stop_notes: {},
		},
	]);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update tour_stop set planned_start_time = '11:30' where tour_plan_id = $1 and position = 2",
		[f.plan],
	);
	await f.db.query("commit");
	assert.equal((await publish()).status, 201);
	const partner = await (await f.partner("tours/list")).json<{
		tours: { client_responses: unknown[] }[];
	}>();
	assert.deepEqual(
		partner.tours[0]?.client_responses.map((item) => item),
		[
			{
				name: "Example client",
				response: "confirmed",
				note: null,
				stops: [
					{ position: 1, status: "confirmed" },
					{ position: 2, status: "needs_reconfirmation" },
				],
			},
			{
				name: "Example co-contact",
				response: "needs_reschedule",
				note: null,
				stops: [
					{ position: 1, status: "needs_reschedule" },
					{ position: 2, status: "needs_reconfirmation" },
				],
			},
		],
	);
	assert.equal((await answer("confirmed")).status, 409);
});
