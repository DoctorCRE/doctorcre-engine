import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { nextTransaction } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { requireTestPartner, type TestSessionEnv } from "../test-worker.ts";

test("the site and its Tours read the same public snapshot while drafts and other sites stay private", async (t) => {
	const fixture = doorTest();
	await fixture.setup();
	const { db, readerUrl, save } = fixture;
	t.after(async () => {
		await db.query("rollback");
		await fixture.cleanup();
	});
	const migration = await readSchema("add-client-website-contents.sql");
	await db.query("set lock_timeout = '5s'");
	await db.query(migration);
	await db.query(migration);
	assert.deepEqual((await db.query("show lock_timeout")).rows, [
		{ lock_timeout: "5s" },
	]);

	const joe = randomUUID();
	const dell = randomUUID();
	const client = randomUUID();
	const deal = randomUUID();
	const otherDeal = randomUUID();
	const formerDeal = randomUUID();
	const plainDeal = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	const draft = randomUUID();
	const slug = "example-site";
	const otherSlug = "second-site";
	const photoUrl = `/website-assets/${slug}/1/${first}/photo.webp`;
	const draftPhotoUrl = `/website-assets/${slug}/2/${second}/draft.webp`;
	const published = "2026-12-01T16:00:00+00:00";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example One', null), ('${dell}', 'person', 'Example Two', null),
			('${client}', 'company', 'Example Clinic', 'inbound');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${joe}'), ('${otherDeal}', 'Second Deal', '${joe}'),
			('${formerDeal}', 'Former Client Deal', '${joe}'), ('${plainDeal}', 'Deal Without Website', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${client}', 'client'), ('${otherDeal}', '${client}', 'client');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash) values
			('${slug}', '${deal}', '${client}', '$2b$12$' || repeat('x', 53)),
			('${otherSlug}', '${otherDeal}', '${client}', '$2b$12$' || repeat('x', 53)),
			('former-site', '${formerDeal}', '${client}', '$2b$12$' || repeat('x', 53));
		insert into property (id, address) values
			('${first}', '1 Example Way'), ('${second}', '2 Example Way'), ('${draft}', '3 Example Way');
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${first}'), ('${deal}', '${second}'), ('${deal}', '${draft}'), ('${otherDeal}', '${first}');
		commit;`);
	await db.query(`
		insert into deal_client_website_revision (slug, revision) values
			('${slug}', 1), ('${slug}', 2), ('${otherSlug}', 1), ('former-site', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, name, address, size_sf, rate) values
			('${slug}', 1, '${second}', 2, 'Alphabet Center', '2 Example Way', null, null),
			('${slug}', 1, '${first}', 1, 'Zebra Center', 'Published address', 1200, '$24/SF'),
			('${slug}', 2, '${draft}', 1, 'Private Draft', '3 Example Way', null, null),
			('${slug}', 2, '${second}', 2, 'Alphabet Center', '2 Example Way', null, null),
			('${otherSlug}', 1, '${draft}', 1, 'Other Site', '3 Example Way', null, null),
			('former-site', 1, '${draft}', 1, 'Former Client', '3 Example Way', null, null);`);
	const approvePhoto = (
		revision: number,
		property: string,
		url: string,
		ref = "example-approval",
	) =>
		db.query(
			`insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ($1, $2, $3, $4, $5)`,
			[slug, revision, property, url, ref],
		);
	for (const wrongPath of [
		draftPhotoUrl,
		`/website-assets/${slug}/2/${first}/photo.webp`,
		`/website-assets/${slug}/1/${second}/photo.webp`,
		`/website-assets/${otherSlug}/1/${first}/photo.webp`,
		`/website-assets/${slug}/1/${first}/%2e%2e`,
	]) {
		await assert.rejects(approvePhoto(1, first, wrongPath), {
			code: "23514",
			constraint: "website_photo_member_path",
		});
	}
	await assert.rejects(approvePhoto(1, first, photoUrl, ""), { code: "23514" });
	await assert.rejects(
		approvePhoto(1, draft, `/website-assets/${slug}/1/${draft}/photo.webp`),
		{ code: "23503" },
	);
	await approvePhoto(1, first, photoUrl);
	await approvePhoto(2, second, draftPhotoUrl);
	await db.query(
		`update deal_client_website_revision set published_at = '${published}' where revision = 1 and slug <> '${otherSlug}';`,
	);

	const { dealClientWebsiteContents, readPublishedWebsiteContents } =
		await import("./client-website-contents.ts");
	const app = new Hono<
		TestSessionEnv & { Bindings: { DATABASE?: { connectionString: string } } }
	>();
	app.use("*", requireTestPartner);
	app.route("/api/engine", dealClientWebsiteContents);
	const partnerRead = (
		id: string,
		options: { partner?: string; signedOut?: boolean; search?: string } = {},
	) =>
		app.request(
			`https://engine.example.test/api/engine/deals/${id}/client-website${options.search ?? ""}`,
			{
				headers: options.signedOut
					? {}
					: { cookie: "__Host-example_session=example" },
			},
			{
				DATABASE: { connectionString: readerUrl },
				DEAL_DOCUMENTS: {
					get: async (key: string) =>
						key === photoUrl.slice(1)
							? {
									body: "example photo bytes",
									httpMetadata: { contentType: "image/webp" },
								}
							: null,
				},
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: {
								slug: options.partner ?? "joe",
								display: "Example Partner",
							},
							csrf_token: "example",
						}),
				},
			},
		);
	const photo = (dealId: string, propertyId: string, signedOut = false) =>
		partnerRead(dealId, { search: `/photos/${propertyId}`, signedOut });
	const visiblePhoto = await photo(deal, first);
	assert.equal(visiblePhoto.status, 200);
	assert.equal(visiblePhoto.headers.get("content-type"), "image/webp");
	assert.equal(await visiblePhoto.text(), "example photo bytes");
	assert.equal((await photo(deal, first, true)).status, 401);
	assert.equal((await photo(deal, second)).status, 404);
	assert.equal((await photo(otherDeal, first)).status, 404);
	const websiteRead = (slug: string) =>
		nextTransaction(readerUrl, "read", (tx) =>
			readPublishedWebsiteContents(tx, { slug }),
		);
	const expected = {
		website: { slug, revision: 1, published_at: published },
		properties: [
			{
				property_id: first,
				name: "Zebra Center",
				address: "Published address",
				size_sf: 1200,
				rate: "$24/SF",
				photo_url: photoUrl,
				position: 1,
			},
			{
				property_id: second,
				name: "Alphabet Center",
				address: "2 Example Way",
				size_sf: null,
				rate: null,
				photo_url: null,
				position: 2,
			},
		],
	};
	for (const partner of ["joe", "dell"]) {
		const response = await partnerRead(deal, { partner });
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), expected);
	}
	assert.deepEqual(await websiteRead(slug), expected);
	assert.equal((await partnerRead(deal, { signedOut: true })).status, 401);
	assert.equal((await partnerRead(randomUUID())).status, 404);
	assert.equal(
		(await partnerRead(deal, { search: "?revision=2" })).status,
		400,
	);
	for (const id of [plainDeal, formerDeal]) {
		assert.deepEqual(await (await partnerRead(id)).json(), {
			website: null,
			properties: [],
		});
	}
	assert.equal(await websiteRead("former-site"), undefined);
	assert.deepEqual(await (await partnerRead(otherDeal)).json(), {
		website: { slug: otherSlug, revision: null, published_at: null },
		properties: [],
	});
	await db.query(
		"update deal_client_website_revision set published_at = $1 where slug = $2",
		[published, otherSlug],
	);
	assert.deepEqual(
		(await websiteRead(otherSlug))?.properties.map((property) => property.name),
		["Other Site"],
	);
	await db.query(`set role engine_reader`);
	try {
		await assert.rejects(
			db.query("select * from deal_client_website_property"),
			{ code: "42501" },
		);
		await assert.rejects(
			db.query("select * from deal_client_website_revision"),
			{ code: "42501" },
		);
		await assert.rejects(
			db.query("select * from deal_client_website_photo_approval"),
			{ code: "42501" },
		);
	} finally {
		await db.query("reset role");
	}
	await assert.rejects(
		db.query(
			`update deal_client_website_property set address = 'Tampered' where slug = $1 and revision = 1`,
			[slug],
		),
		{ code: "23514" },
	);
	await assert.rejects(
		db.query(
			`delete from deal_client_website_photo_approval where slug = $1 and revision = 1`,
			[slug],
		),
		{ code: "23514" },
	);

	const makeTour = (deal: string, property_id: string) =>
		save({ user: "joe" }, `deals/${deal}/tours`, {
			idempotency_key: randomUUID(),
			planned_on: "2026-12-15",
			stops: [{ property_id }],
		});
	const [created, tour] = await makeTour(deal, first);
	const [plainCreated, withoutSite] = await makeTour(plainDeal, second);
	assert.equal(created, 201);
	assert.equal(plainCreated, 201);

	await db.query(
		"update deal_client_website_revision set published_at = $1 where slug = $2 and revision = 2",
		["2026-12-02T16:00:00Z", slug],
	);
	const after = await websiteRead(slug);
	assert.equal(after?.website.revision, 2);
	assert.deepEqual(
		after?.properties.map(({ property_id, photo_url }) => [
			property_id,
			photo_url,
		]),
		[
			[draft, null],
			[second, draftPhotoUrl],
		],
	);
	assert.deepEqual(await (await partnerRead(deal)).json(), after);
	const tourPath = `deals/${deal}/tours/${tour.id}`;
	const [, plan] = await save({ user: "dell" }, tourPath, {}, "GET");
	assert.deepEqual(plan.stops, [
		{
			property_id: first,
			position: 1,
			name: null,
			address: "1 Example Way",
			planned_start_time: null,
		},
	]);

	const complete = {
		revision: tour.revision,
		happened_at: "2026-12-15T14:00:00-06:00",
		visited_stops: [{ property_id: first }],
	};
	const [status, receipt] = await save(
		{ user: "joe" },
		`${tourPath}/complete`,
		{ ...complete, idempotency_key: randomUUID() },
	);
	assert.equal(status, 200);
	assert.deepEqual(
		await save({ user: "dell" }, `${tourPath}/complete`, {
			...complete,
			idempotency_key: randomUUID(),
		}),
		[200, receipt],
	);
	const cancelPath = `deals/${plainDeal}/tours/${withoutSite.id}/cancel`;
	const cancel = {
		revision: withoutSite.revision,
		idempotency_key: randomUUID(),
	};
	const [cancelled, cancellation] = await save(
		{ user: "dell" },
		cancelPath,
		cancel,
	);
	assert.equal(cancelled, 200);
	assert.deepEqual(await save({ user: "dell" }, cancelPath, cancel), [
		200,
		{ ...cancellation, replayed: true },
	]);
});

test("a live portal release supplies the deal's published properties and photos ahead of a legacy site", async (t) => {
	const fixture = doorTest();
	await fixture.setup();
	const { db, readerUrl, writerUrl } = fixture;
	t.after(() => fixture.cleanup());

	const joe = randomUUID();
	const client = randomUUID();
	const deal = randomUUID();
	const otherDeal = randomUUID();
	const legacyPlace = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	const release = randomUUID();
	const otherRelease = randomUUID();
	const legacySlug = "example-legacy";
	const portalSlug = "example-portal";
	const otherSlug = "example-other-portal";
	const photoUrl = `/website-assets/${portalSlug}/1/${first}/photo.webp`;
	const published = "2026-12-01T16:00:00+00:00";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example One', null), ('${client}', 'company', 'Example Clinic', 'inbound');
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${joe}'), ('${otherDeal}', 'Second Deal', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${client}', 'client'), ('${otherDeal}', '${client}', 'client');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at) values
			('${legacySlug}', '${deal}', '${client}', '$2b$12$' || repeat('x', 53), null),
			('${portalSlug}', '${deal}', '${client}', '$2b$12$' || repeat('x', 53), now()),
			('${otherSlug}', '${otherDeal}', '${client}', '$2b$12$' || repeat('x', 53), now());
		insert into property (id, address) values
			('${legacyPlace}', '1 Example Way'), ('${first}', '2 Example Way'), ('${second}', '3 Example Way');
		insert into deal_property (deal_id, property_id) values
			('${deal}', '${legacyPlace}'), ('${deal}', '${first}'), ('${deal}', '${second}');
		commit;
		insert into deal_client_website_revision (slug, revision) values
			('${legacySlug}', 1), ('${portalSlug}', 1), ('${portalSlug}', 2), ('${otherSlug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, name, address, size_sf, rate) values
			('${legacySlug}', 1, '${legacyPlace}', 1, 'Legacy Place', '1 Example Way', null, null),
			('${portalSlug}', 1, '${second}', 2, null, '3 Example Way', null, null),
			('${portalSlug}', 1, '${first}', 1, 'Released Place', '2 Example Way', 1200, '$24/SF'),
			('${portalSlug}', 2, '${second}', 1, 'Unapproved Draft', '3 Example Way', null, null),
			('${otherSlug}', 1, '${second}', 1, 'Other Deal Place', '3 Example Way', null, null);
		insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ('${portalSlug}', 1, '${first}', '${photoUrl}', 'example-approval');
		update deal_client_website_revision set published_at = '${published}' where revision = 1;`);

	const { dealClientWebsiteContents } = await import(
		"./client-website-contents.ts"
	);
	const app = new Hono<TestSessionEnv>();
	app.use("*", requireTestPartner);
	app.route("/api/engine", dealClientWebsiteContents);
	const read = (
		id: string,
		{ path = "", partner = "joe", writer = true } = {},
	) =>
		app.request(
			`https://engine.example.test/api/engine/deals/${id}/client-website${path}`,
			{ headers: { cookie: "__Host-example_session=example" } },
			{
				DATABASE: { connectionString: readerUrl },
				...(writer && { DATABASE_WRITER: { connectionString: writerUrl } }),
				DEAL_DOCUMENTS: {
					get: async (key: string) =>
						key === photoUrl.slice(1)
							? {
									body: "example photo bytes",
									httpMetadata: { contentType: "image/webp" },
								}
							: null,
				},
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: { slug: partner, display: "Example Partner" },
							csrf_token: "example",
						}),
				},
			},
		);
	const contents = async (id: string) => (await read(id)).json();
	const legacy = {
		website: { slug: legacySlug, revision: 1, published_at: published },
		properties: [
			{
				property_id: legacyPlace,
				name: "Legacy Place",
				address: "1 Example Way",
				size_sf: null,
				rate: null,
				photo_url: null,
				position: 1,
			},
		],
	};
	const photo = `/photos/${first}`;
	assert.deepEqual(await contents(deal), legacy);
	assert.equal((await read(deal, { path: photo })).status, 404);

	await db.query(`insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by) values
		('${release}', '${deal}', 'website_revision', '${portalSlug}', 1, '${joe}'),
		('${otherRelease}', '${otherDeal}', 'website_revision', '${otherSlug}', 1, '${joe}')`);
	assert.deepEqual(await contents(deal), {
		website: { slug: portalSlug, revision: 1, published_at: published },
		properties: [
			{
				property_id: first,
				name: "Released Place",
				address: "2 Example Way",
				size_sf: 1200,
				rate: "$24/SF",
				photo_url: photoUrl,
				position: 1,
			},
			{
				property_id: second,
				name: null,
				address: "3 Example Way",
				size_sf: null,
				rate: null,
				photo_url: null,
				position: 2,
			},
		],
	});
	assert.deepEqual(await contents(otherDeal), {
		website: { slug: otherSlug, revision: 1, published_at: published },
		properties: [
			{
				property_id: second,
				name: "Other Deal Place",
				address: "3 Example Way",
				size_sf: null,
				rate: null,
				photo_url: null,
				position: 1,
			},
		],
	});
	const shown = await read(deal, { path: photo });
	assert.equal(shown.status, 200);
	assert.equal(await shown.text(), "example photo bytes");
	assert.equal(
		(await read(deal, { path: `/photos/${legacyPlace}` })).status,
		404,
	);
	assert.equal((await read(otherDeal, { path: photo })).status, 404);
	assert.equal((await read(deal, { partner: "stranger" })).status, 422);
	assert.equal((await read(deal, { writer: false })).status, 503);

	await db.query("update portal_release set withdrawn_at = now()");
	assert.deepEqual(await contents(deal), legacy);
	assert.deepEqual(await contents(otherDeal), {
		website: null,
		properties: [],
	});
});
