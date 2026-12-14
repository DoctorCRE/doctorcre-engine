import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Hono } from "hono";
import { refuse } from "./answer.ts";
import {
	laneCFixture,
	memoryBucket,
	pngFixture,
	samplePng,
} from "./client-portal/uploads.test-support.ts";
import { disabledWebsiteHash } from "./client-portal/websites.ts";
import { confirmDocSave } from "./doc-confirmation.ts";
import {
	type DocSkillBindings,
	openDocSkillArtifact,
	stageSkillInput,
	stageSkillResult,
} from "./doc-skill-results.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { SaveRefusal } from "./save.ts";

const slug = "example-shortlist";

test("shortlist staging accepts selections and rejects private fields and undated claims", async () => {
	const deal = randomUUID();
	const property_id = randomUUID();
	const base = { kind: "website_revision", slug };
	const selection = { properties: [{ property_id }] };
	const input = stageSkillInput.parse({ ...base, shortlist: selection });
	for (const privateField of [
		{ rank: 1 },
		{ raw_comps: ["example raw comp"] },
		{ broker_note: "example private note" },
		{ reaction: { note: "example other contact comment" } },
		{ claim: { text: "example undated claim" } },
	]) {
		assert.equal(
			stageSkillInput.safeParse({
				...base,
				shortlist: { properties: [{ property_id, ...privateField }] },
			}).success,
			false,
		);
	}
	const staged = memoryBucket();
	await stageSkillResult(
		randomUUID(),
		{ kind: "deal", id: deal, skill: "client_website" },
		{ DEAL_DOCUMENTS: staged.bucket },
		input,
		undefined,
	);
	const [stored] = staged.objects.values();
	assert.ok(stored);
	assert.deepEqual(JSON.parse(stored.data.toString("utf8")), selection);
});

test("review uses dated shared facts, compares exact releases, and requires approval of each photo revision", async (t) => {
	const f = await laneCFixture(t);
	const conversation = randomUUID();
	const removed = randomUUID();
	const updated = randomUUID();
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${f.member}';
		insert into party_role (party_id, role) values ('${f.member}', 'client');
		insert into client (party_id, owner_user_id) values ('${f.member}', '${f.owner}');
		insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${f.member}', 'client');
		insert into property (id, address, name) values
			('${removed}', '2 Example Way', 'Example removed'),
			('${updated}', '3 Example Way', 'Example updated');
		insert into deal_property (deal_id, property_id) values ('${f.deal}', '${updated}');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at)
			values ('${slug}', '${f.deal}', '${f.member}', '${disabledWebsiteHash}', now());
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, address, name, rate)
			values ('${slug}', 1, '${removed}', 1, '2 Example Way', 'Example removed', null),
				('${slug}', 1, '${updated}', 2, '3 Example Way', 'Example updated', 'Earlier quote');
		insert into deal_client_website_photo_approval (slug, revision, property_id, photo_url, approval_ref)
			values ('${slug}', 1, '${updated}', '/website-assets/${slug}/1/${updated}/earlier.png', repeat('a', 64));
		update deal_client_website_revision set published_at = now() where slug = '${slug}';
		insert into portal_release (deal_id, kind, website_slug, website_revision, released_by)
			values ('${f.deal}', 'website_revision', '${slug}', 1, '${f.owner}');
		update portal_release set space_notes = 'example private note', parking_summary = 'example raw comp'
			where id = '${f.propertyRelease}';
		insert into doc_conversation (id, owner_user_id) values ('${conversation}', '${f.owner}');
		insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id)
			values ('${conversation}', '${f.owner}', 'client_website', '${f.deal}');
		insert into portal_property_reaction (deal_id, property_id, party_id, reaction, note)
			values ('${f.deal}', '${f.property}', '${f.other}', 'love', 'example other contact comment');
		commit;
	`);
	const bindings = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: f.r2.bucket,
		CLIENT_PORTAL_ORIGIN: "https://client.example.test",
	};
	const app = new Hono<NextSaveEnv & { Bindings: DocSkillBindings }>();
	app.use("*", async (c, next) => {
		c.set("stamp", { user: "partner_a" });
		await next();
	});
	app.onError((error, c) => {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		throw error;
	});
	app.get(
		"/api/engine/doc/turns/:id/skill-artifact/:sha256",
		openDocSkillArtifact,
	);
	app.post("/api/engine/doc/turns/:id/confirmation", confirmDocSave);
	const stage = async (
		position: number,
		bytes: Uint8Array,
		candidate = updated,
	) => {
		const turn = randomUUID();
		const draft = stageSkillInput.parse({
			kind: "website_revision",
			slug,
			shortlist: {
				properties: [
					{ property_id: f.property },
					{
						property_id: candidate,
						photo: {
							type: "image/png",
							content_base64: Buffer.from(bytes).toString("base64"),
						},
					},
				],
			},
		});
		const proposal = await stageSkillResult(
			turn,
			{ kind: "deal", id: f.deal, skill: "client_website" },
			bindings,
			draft,
			undefined,
		);
		await f.db.query(
			`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
			 values ($1, $2, $3, $4, $5, 'example', 'Prepare a shortlist', 'answered', $6)`,
			[turn, conversation, f.owner, position, randomUUID(), { proposal }],
		);
		return {
			preview: () => app.request(proposal.preview_href, {}, bindings),
			confirm: (digest?: string | null, approve_photos = false) =>
				app.request(
					`/api/engine/doc/turns/${turn}/confirmation`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							idempotency_key: randomUUID(),
							edits: {
								kind: "website_publish",
								deal_id: f.deal,
								slug,
								sha256: proposal.sha256,
								...(digest && { shortlist_review: { digest, approve_photos } }),
							},
						}),
					},
					bindings,
				),
		};
	};
	const first = await stage(1, samplePng);
	const firstPreview = await first.preview();
	assert.equal(firstPreview.status, 200, await firstPreview.clone().text());
	const reviewed = firstPreview.headers.get("X-Shortlist-Review");
	assert.ok(reviewed);
	assert.equal(firstPreview.headers.get("X-Shortlist-Photos"), "required");
	const html = await firstPreview.text();
	for (const label of [
		"Changes since last release",
		"Added",
		"Example property",
		"Removed",
		"Example removed",
		"Updated",
		"Example updated",
		"Photo changed",
		"Dated claim changed",
		"Comparison highlights",
		"Client questions",
		"Preview feedback link",
		"2026-12-01",
	])
		assert.ok(html.includes(label), label);
	assert.doesNotMatch(
		html,
		/example private note|example raw comp|example other contact comment/i,
	);
	assert.doesNotMatch(html.split("</main>")[0] ?? "", /<img/);
	assert.match(html, /Photos to approve[\s\S]*<img/);
	const website = `/deals/${f.deal}/website`;
	assert.equal((await first.confirm()).status, 409);
	assert.equal((await first.confirm(reviewed)).status, 409);
	assert.match(await (await f.client(website)).text(), /Example removed/);

	const replacementImage = pngFixture(1, 1, Buffer.from([0, 20, 40, 60]));
	const revised = await stage(2, replacementImage);
	assert.equal((await first.preview()).status, 409);
	assert.equal((await first.confirm(reviewed, true)).status, 409);
	assert.equal((await revised.confirm(reviewed, true)).status, 409);
	const preview = await revised.preview();
	assert.equal(preview.status, 200);
	const revisedReview = preview.headers.get("X-Shortlist-Review");
	assert.ok(revisedReview);
	assert.notEqual(revisedReview, reviewed);
	assert.equal((await revised.confirm(revisedReview)).status, 409);

	await f.db.query(
		"update portal_release set cost_as_of_on = null where id = $1",
		[f.propertyRelease],
	);
	assert.equal((await revised.confirm(revisedReview, true)).status, 409);
	const fresh = await revised.preview();
	assert.equal(fresh.status, 200);
	assert.doesNotMatch(await fresh.clone().text(), /2026-12-01|\$30 base/);
	const published = await revised.confirm(
		fresh.headers.get("X-Shortlist-Review"),
		true,
	);
	assert.equal(published.status, 200, await published.clone().text());
	const site = await f.client(website);
	assert.equal(site.status, 200);
	const siteBody = site.clone();
	const { properties } = await siteBody.json<{
		properties: { property_id: string; photo_href: string | null }[];
	}>();
	const content = await site.text();
	assert.doesNotMatch(
		content,
		/Example removed|example private note|example raw comp|example other contact comment|2026-12-01/i,
	);
	assert.match(content, /Example updated/);
	const photoHref = properties.find(
		({ property_id }) => property_id === updated,
	)?.photo_href;
	assert.ok(photoHref);
	const photo = await f.client(photoHref);
	assert.equal(photo.status, 200);
	assert.deepEqual(Buffer.from(await photo.arrayBuffer()), replacementImage);

	const identical = await stage(3, replacementImage);
	const sameContent = await identical.preview();
	assert.equal(sameContent.status, 200);
	assert.match(await sameContent.text(), /No property, photo or claim changes/);
	const sameContentReview = sameContent.headers.get("X-Shortlist-Review");
	assert.ok(sameContentReview);
	assert.equal((await identical.confirm(sameContentReview)).status, 409);
	const newerCopy = await stage(4, replacementImage);
	const newCopyPreview = await newerCopy.preview();
	assert.equal(newCopyPreview.status, 200);
	assert.notEqual(
		newCopyPreview.headers.get("X-Shortlist-Review"),
		sameContentReview,
	);
	assert.equal((await newerCopy.confirm(sameContentReview, true)).status, 409);

	const outsideDeal = await stage(5, samplePng, removed);
	assert.equal((await outsideDeal.preview()).status, 409);
	assert.equal(
		(await outsideDeal.confirm(fresh.headers.get("X-Shortlist-Review"), true))
			.status,
		409,
	);
});
