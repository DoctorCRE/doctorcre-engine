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
	assert.deepEqual(
		(await f.db.query("select response from portal_tour_response")).rows,
		[{ response: "needs_reschedule" }],
	);
	assert.deepEqual(
		(await f.db.query("select planned_start_time from tour_plan")).rows,
		[{ planned_start_time: "08:30" }],
	);
	assert.deepEqual((await f.db.query("select what from home_update")).rows, [
		{ what: "A client needs to reschedule a tour" },
	]);
	const current = await (await f.client(page)).json<Listing>();
	assert.equal(current.tours.length, 1);
	assert.equal(current.tours[0]?.id, updated.tour_revision_id);
	assert.deepEqual(current.tours[0]?.responses, []);
});
