import assert from "node:assert/strict";
import test from "node:test";
import { laneCFixture } from "../../client-portal/uploads.test-support.ts";
import { tourItineraryInput } from "./tours.ts";

const post = (data: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(data),
});

type Published = { tour_revision_id: string };
const tourNotice = (to: string) => ({
	from: { name: "Example broker", email: "portal@doctorcre.com" },
	to,
	subject: "Example broker shared a tour plan",
});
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
	await f.pending();
	const notices = () =>
		f.mail.map(({ from, to, subject }) => ({ from, to, subject }));
	assert.deepEqual(notices(), [
		tourNotice("member@example.test"),
		tourNotice("other@example.test"),
	]);
	assert.equal(
		f.mail[0]?.text,
		`Example broker shared an updated tour plan in your client portal.\n\nhttps://client.example.test/deals/${f.deal}/tours\n\nSign in with this email address to see it.`,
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
	await f.pending();
	assert.deepEqual(notices().slice(2), [
		tourNotice("member@example.test"),
		tourNotice("other@example.test"),
	]);
	assert.doesNotMatch(
		JSON.stringify(f.mail),
		/Example meeting note|Example Way|Suite 3|Example deal|10:00/,
	);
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

test("publishing overlapping stops is refused and never records attendance", async (t) => {
	const f = await laneCFixture(t);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ($1, $2, 2, '09:40')",
		[f.plan, f.property],
	);
	await f.db.query("commit");
	const published = await f.partner(
		`tours/${f.plan}/publish`,
		post({ time_zone: "America/Chicago" }),
	);
	assert.equal(published.status, 409);
	assert.partialDeepStrictEqual(await published.json(), {
		error: "tour_infeasible",
		issues: [{ kind: "overlap", from: 1, to: 2 }],
	});
	await f.pending();
	assert.deepEqual(f.mail, [], "a refused publish mails nobody");
	assert.deepEqual(
		(await f.db.query("select * from portal_tour_revision")).rows,
		[],
	);
	assert.deepEqual(
		(await f.db.query("select completed_activity_id from tour_plan")).rows,
		[{ completed_activity_id: null }],
	);
});

// PostgreSQL accepts imported IDs without RFC 4122 version and variant nibbles.
const importedBroker = "00000000-0000-9000-0000-000000000003";

test("recorded broker confirmations for an imported broker stay scoped to unchanged stops and never prove attendance", async (t) => {
	const f = await laneCFixture(t);
	const broker = importedBroker;
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example broker')",
		[broker],
	);
	await f.db.query(
		"insert into building_ownership (property_id, party_id, kind, source) values ($1, $2, 'listing_agent', 'Example listing')",
		[f.property, broker],
	);
	await f.db.query(
		"insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values ($1, $2, 2, '11:00')",
		[f.plan, f.property],
	);
	await f.db.query("commit");
	const publish = (body: object) =>
		f.partner(
			`tours/${f.plan}/publish`,
			post({ time_zone: "America/Chicago", ...body }),
		);
	const confirm = (position: number, time: string) => ({
		party_id: broker,
		fingerprint: JSON.stringify([
			"2030-01-01",
			position,
			f.property,
			"1 Example Way",
			time,
			30,
		]),
	});
	const receipt = await publish({
		broker_confirmations: {
			1: [confirm(1, "09:30")],
			2: [confirm(2, "11:00")],
		},
	});
	assert.equal(receipt.status, 201);
	const read = async () => {
		const listing = await (await f.partner("tours/list")).json<{
			tours: { broker_responses: unknown[] }[];
		}>();
		return listing.tours[0]?.broker_responses;
	};
	assert.deepEqual(await read(), [
		{ party_id: broker, position: 1, status: "confirmed" },
		{ party_id: broker, position: 2, status: "confirmed" },
	]);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update tour_stop set planned_start_time = '11:30' where tour_plan_id = $1 and position = 2",
		[f.plan],
	);
	await f.db.query("commit");
	assert.deepEqual(await read(), [
		{ party_id: broker, position: 1, status: "confirmed" },
		{ party_id: broker, position: 2, status: "needs_reconfirmation" },
	]);
	assert.equal(
		(await publish({ broker_confirmations: { 2: [confirm(2, "11:00")] } }))
			.status,
		409,
	);
	assert.equal(
		(await publish({ broker_confirmations: { 2: [confirm(2, "11:30")] } }))
			.status,
		201,
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select completed_activity_id from tour_plan where id = $1",
				[f.plan],
			)
		).rows,
		[{ completed_activity_id: null }],
	);
	const client = await (await f.client(`/deals/${f.deal}/tours`)).json();
	assert.doesNotMatch(
		JSON.stringify(client),
		/brokers_confirmed|invitation|Example broker/,
	);
});

test("broker confirmations accept an imported broker party ID and refuse a malformed one", () => {
	const confirmed = (party_id: string) =>
		tourItineraryInput.safeParse({
			time_zone: "America/Chicago",
			broker_confirmations: { "1": [{ party_id, fingerprint: "example" }] },
		}).success;
	assert.ok(confirmed(importedBroker));
	assert.equal(confirmed("not-a-uuid"), false);
});
