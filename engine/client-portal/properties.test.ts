import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { laneCFixture } from "./uploads.test-support.ts";

test("TR-1 shares a deal property through PartnerApp and displays its entered shortlist facts", async (t) => {
	const f = await laneCFixture(t);
	const path = `/deals/${f.deal}/properties`;
	const state = await (await f.partner("sharing/state")).json<{
		shareable: { kind: string; subject_id: string; label: string }[];
	}>();
	assert.deepEqual(
		state.shareable
			.filter(({ kind }) => kind === "property")
			.map(({ subject_id, label }) => [subject_id, label]),
		[[f.property, "Example property"]],
	);
	assert.equal(
		(
			await f.partner(`sharing/releases/${f.propertyRelease}/withdraw`, {
				method: "POST",
			})
		).status,
		204,
	);
	const share = (facts = {}, deal = f.deal) =>
		f.partner(
			"sharing/releases",
			{
				method: "POST",
				body: JSON.stringify({
					kind: "property",
					subject: f.property,
					...facts,
				}),
			},
			deal,
		);
	assert.equal((await share({}, f.siblingDeal)).status, 404);
	assert.equal((await share()).status, 201);
	const shortlist = async () =>
		(await f.client(path)).json<{
			properties: {
				estimated_monthly_cost: string | null;
				suite_label: string | null;
				parking_summary: string | null;
				space_notes: string | null;
				build_out_contribution: string | null;
			}[];
		}>();
	assert.equal((await shortlist()).properties[0]?.estimated_monthly_cost, null);
	assert.equal(
		(
			await share({
				base_rent_psf_year: 30,
				estimated_opex_psf_year: 8,
				rentable_sq_ft: 2400,
				cost_as_of_on: "2026-12-01",
				build_out_contribution: "Example allowance",
				parking_summary: "Example garage",
				space_notes: "Example corner space",
				suite_label: "Suite 5",
			})
		).status,
		201,
	);
	const [property] = (await shortlist()).properties;
	assert.ok(property);
	assert.equal(property.estimated_monthly_cost, "7600");
	assert.equal(property.suite_label, "Suite 5");
	assert.equal(property.parking_summary, "Example garage");
	assert.equal(property.space_notes, "Example corner space");
	assert.equal(property.build_out_contribution, "Example allowance");
});

type Properties = {
	properties: {
		estimated_monthly_cost: string | null;
		cost_as_of_on: string;
		suite_label: string;
		has_photo: boolean;
		address: string;
		reactions: unknown[];
	}[];
};

test("TR-1 calculates the published monthly estimate and withholds missing estimates and object keys", async (t) => {
	const f = await laneCFixture(t);
	const path = `/deals/${f.deal}/properties`;
	const data = await (await f.client(path)).json<Properties>();
	assert.equal(data.properties[0]?.estimated_monthly_cost, "7917");
	assert.equal(data.properties[0]?.cost_as_of_on, "2026-12-01");
	assert.equal(data.properties[0]?.suite_label, "Suite 3");
	assert.equal(data.properties[0]?.has_photo, true);
	assert.equal("photo_object_key" in (data.properties[0] ?? {}), false);
	assert.equal(
		(await f.client(`/files/${f.propertyRelease}?photo=1`)).status,
		200,
	);
	await f.db.query(
		"update portal_release set estimated_opex_psf_year = null where id = $1",
		[f.propertyRelease],
	);
	const missing = await (await f.client(path)).json<Properties>();
	assert.equal(missing.properties[0]?.estimated_monthly_cost, null);
});

test("TR-2 attributes editable reactions to the session contact and preserves them across property edits", async (t) => {
	const f = await laneCFixture(t);
	const path = `/deals/${f.deal}/properties`;
	const post = (body: unknown) => ({
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	assert.equal(
		(
			await f.client(
				`${path}/${f.property}/reaction`,
				post({
					reaction: "love",
					note: "Example note",
					tags: ["Parking"],
					party_id: f.other,
				}),
			)
		).status,
		200,
	);
	await f.db.query("begin; set local engine.job = 'old_system'");
	await f.db.query(
		"update property set address = '2 Example Way' where id = $1",
		[f.property],
	);
	await f.db.query("commit");
	assert.equal(
		(
			await f.client(
				`${path}/${f.property}/reaction`,
				post({ reaction: "maybe" }),
			)
		).status,
		200,
	);
	const data = await (await f.client(path, {}, "other")).json<Properties>();
	assert.equal(data.properties[0]?.address, "2 Example Way");
	assert.deepEqual(data.properties[0]?.reactions, [
		{
			property_id: f.property,
			author: "Example client",
			mine: false,
			reaction: "maybe",
			note: "Example note",
			tags: ["Parking"],
		},
	]);
	assert.equal(
		(
			await f.client(
				`${path}/${randomUUID()}/reaction`,
				post({ reaction: "pass" }),
			)
		).status,
		404,
	);
	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[f.propertyRelease],
	);
	assert.equal(
		(
			await f.client(
				`${path}/${f.property}/reaction`,
				post({ reaction: "pass" }),
			)
		).status,
		404,
	);
	assert.equal(
		(await f.client(`/files/${f.propertyRelease}?photo=1`)).status,
		404,
	);
});
