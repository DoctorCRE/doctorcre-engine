import assert from "node:assert/strict";
import test from "node:test";
import { laneCFixture } from "../../client-portal/uploads.test-support.ts";

const post = (data: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(data),
});

type Published = { tour_revision_id: string };
type ClientListing = { tours: { itinerary: { stops: { time: string }[] } }[] };
type PartnerListing = {
	contacts: { name: string }[];
	tours: {
		revisions: {
			id: string;
			release_id: string | null;
			responses: { name: string; response: string }[];
		}[];
	}[];
};

test("TR-3 publishes and replaces an allowlisted itinerary, keeping private edits out until release", async (t) => {
	const f = await laneCFixture(t);
	const path = `tours/${f.plan}/publish`;
	const itinerary = {
		time_zone: "America/Chicago",
		stops: { "1": { note: "Example meeting note" } },
	};
	assert.equal(
		(await f.partner(path, post(itinerary), f.siblingDeal)).status,
		404,
	);
	const initial = await f.partner(path, post(itinerary));
	assert.equal(initial.status, 201);
	const first = await initial.json<Published>();
	assert.deepEqual(
		await (await f.partner(path, post(itinerary))).json(),
		first,
	);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update tour_stop set planned_start_time = '10:00' where tour_plan_id = $1",
		[f.plan],
	);
	await f.db.query("commit");
	const clientPath = `/deals/${f.deal}/tours`;
	const before = await (await f.client(clientPath)).json<ClientListing>();
	assert.deepEqual(before.tours[0]?.itinerary, {
		date: "2030-01-01",
		time_zone: "America/Chicago",
		stops: [
			{
				address: "1 Example Way",
				property_id: f.property,
				time: "09:30",
				suite: "Suite 3",
				note: "Example meeting note",
			},
		],
	});
	const updated = await f.partner(path, post(itinerary));
	assert.equal(updated.status, 201);
	const next = await updated.json<Published>();
	assert.notEqual(next.tour_revision_id, first.tour_revision_id);
	const after = await (await f.client(clientPath)).json<ClientListing>();
	assert.equal(after.tours[0]?.itinerary.stops[0]?.time, "10:00");
	assert.doesNotMatch(JSON.stringify(after), /Private itinerary text/);
	const { rows } = await f.db.query(
		"select itinerary from portal_tour_revision",
	);
	assert.doesNotMatch(JSON.stringify(rows), /Private itinerary text/);
});

test("TR-6 partners see historical responses against their exact revision", async (t) => {
	const f = await laneCFixture(t);
	const publish = (note: string) =>
		f.partner(
			`tours/${f.plan}/publish`,
			post({
				time_zone: "America/Chicago",
				stops: { 1: { note } },
			}),
		);
	const first = await (await publish("Meet outside")).json<Published>();
	assert.equal(
		(
			await f.client(
				`/deals/${f.deal}/tours/${f.plan}/response`,
				post({
					tour_revision_id: first.tour_revision_id,
					response: "confirmed",
				}),
			)
		).status,
		200,
	);
	const next = await (await publish("Meet at reception")).json<Published>();
	const result = await (await f.partner("tours/list")).json<PartnerListing>();
	assert.deepEqual(
		result.contacts.map((item: { name: string }) => item.name),
		["Example client", "Example co-contact"],
	);
	const [current, past] = result.tours[0]?.revisions ?? [];
	assert.equal(current?.id, next.tour_revision_id);
	assert.deepEqual(current?.responses, []);
	assert.equal(past?.id, first.tour_revision_id);
	assert.equal(past?.release_id, null);
	assert.equal(past?.responses[0]?.name, "Example client");
	assert.equal(past?.responses[0]?.response, "confirmed");
});
