import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import type { RfpLoiPreview } from "../../shared/rfp-loi.ts";
import { isCompleteWordDocument } from "../doc-file-templates.ts";
import { openXmlPackage, openXmlPart } from "../doc-workbook.ts";
import type { DatabaseEnv } from "../reader.ts";
import { connectionString, db, owner, sharedDeal } from "../test-doc.ts";
import {
	bucketMemory,
	documentXml,
	paragraph,
	recordTemplate,
	run,
	word,
	wordPart,
} from "../test-doc-file-templates.ts";
import { dealSourceReads } from "./routes.ts";

const app = new Hono<DatabaseEnv>()
	.use(async (c, next) => {
		c.set("partner", { slug: "joe", display: "Joe" });
		await next();
	})
	.route("/api/engine", dealSourceReads);

async function fixture({ clause = true, missingSlot = false } = {}) {
	const {
		ref: { id: deal },
	} = await sharedDeal(
		`Example confidential negotiation strategy ${randomUUID()}`,
	);
	const ids = Array.from({ length: 8 }, () => randomUUID());
	const [
		client,
		replacement,
		broker,
		otherBroker,
		site,
		otherSite,
		offer,
		otherOffer,
	] = ids;
	const { bindings, files } = bucketMemory();
	let onWordRead: (() => Promise<void>) | undefined;
	const bucket = bindings.DEAL_DOCUMENTS;
	assert.ok(bucket);
	const getWord = bucket.get.bind(bucket);
	bucket.get = async (key) => {
		await onWordRead?.();
		return getWord(key);
	};
	const template = `example_${deal.replaceAll("-", "")}`;
	const concept = `${template}_clause`;
	const text = "Example approved delivery clause.";
	const wordBytes = word(
		documentXml(
			paragraph(run("[[FILL: Client = party.client.name]]")) +
				paragraph(run("[[FILL: Property = deal.property_address]]")) +
				paragraph(
					run("[[FILL: Recipient = party.landlord_or_seller_broker.name]]"),
				) +
				paragraph(run("[[FILL: Rent = offer.rent_per_sf_yr]]")) +
				paragraph(run(`[[CLAUSE: ${concept}]]`)) +
				(missingSlot ? paragraph(run("[[FILL: Suite number]]")) : ""),
		),
	);
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		update company_document_template set retired_on = knowledge_business_day()
		from stamp where key like 'example_%' and retired_on is null`);
	await recordTemplate(files, template, wordBytes, { clauses: [concept] });
	await db.query("begin");
	try {
		await db.query("select set_config('engine.job', 'old_system', true)");
		await db.query(
			"insert into deal_kind (slug, label) values ('build_to_suit', 'Build-to-suit') on conflict do nothing",
		);
		await db.query(
			"insert into role (slug, label) values ('listing_agent', 'Listing agent') on conflict do nothing",
		);
		await db.query("update deal set kind = 'build_to_suit' where id = $1", [
			deal,
		]);
		await db.query(
			"update company_document_template set deal_kind = 'build_to_suit' where key = $1",
			[template],
		);
		await db.query(
			`insert into party (id, kind, name, how_found) values
			($1, 'company', 'Example Practice LLC', 'referral'), ($2, 'company', 'Example Replacement LLC', 'referral'),
			($3, 'person', 'Example First Broker', null), ($4, 'person', 'Example Other Broker', null)`,
			[client, replacement, broker, otherBroker],
		);
		await db.query(
			"insert into party_role (party_id, role) values ($1, 'client'), ($2, 'client')",
			[client, replacement],
		);
		await db.query(
			"insert into client (party_id, owner_user_id) values ($1,$3), ($2,$3)",
			[client, replacement, owner],
		);
		await db.query(
			"insert into deal_party (deal_id, party_id, role) values ($1,$2,'client'), ($1,$3,'listing_agent'), ($1,$4,'listing_agent')",
			[deal, client, broker, otherBroker],
		);
		await db.query(
			`insert into party_email (party_id, address, label, is_primary)
			values ($1, 'first@example.test', 'work', true), ($2, 'other@example.test', 'work', true)`,
			[broker, otherBroker],
		);
		await db.query(
			"insert into property (id, address) values ($1,'101 Example Way'), ($2,'202 Sample Lane')",
			[site, otherSite],
		);
		await db.query(
			"insert into deal_property (deal_id, property_id) values ($1,$2), ($1,$3)",
			[deal, site, otherSite],
		);
		await db.query(
			`insert into offer (id, deal_id, property_id, from_party_id, from_role, round, offered_at, expires_on, rent_per_sf_yr, other_terms)
			values ($1,$2,$3,$4,'listing_agent',1,now(),'2099-07-01',31,'Example internal term'),
				($5,$2,$6,$7,'listing_agent',2,now(),'2099-08-01',44,'Example other private term')`,
			[offer, deal, site, broker, otherOffer, otherSite, otherBroker],
		);
		await db.query(
			`with files as (
				insert into document (name, r2_bucket, r2_key, content_type)
				values ('Example first floor plan.pdf', 'deal_documents', gen_random_uuid()::text, 'application/pdf'),
					('Example other floor plan.pdf', 'deal_documents', gen_random_uuid()::text, 'application/pdf'),
					('Example shared source.pdf', 'deal_documents', gen_random_uuid()::text, 'application/pdf')
				returning id, name
			)
			insert into offer_document (offer_id, document_id)
			select $1::uuid, id from files where name <> 'Example other floor plan.pdf'
			union all select $2::uuid, id from files where name <> 'Example first floor plan.pdf'`,
			[offer, otherOffer],
		);
		await db.query(
			`insert into document_kind (slug, label) values ('signed_representation_agreement', 'Signed representation agreement') on conflict do nothing`,
		);
		await db.query(
			`insert into document (deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes)
			values ($1,'signed_representation_agreement','Example signed agreement.pdf','deal_documents',$2,'application/pdf',$3,12)`,
			[deal, randomUUID(), "f".repeat(64)],
		);
		const existing = await db.query(
			"select id from email_template_variant where template_key = 'rfp_loi' and space = 'new_construction'",
		);
		if (!existing.rowCount) {
			const variant = randomUUID();
			await db.query(
				"insert into email_template_variant (id, template_key, space, source_file) values ($1,'rfp_loi','new_construction','Example.emltpl')",
				[variant],
			);
			await db.query(
				`insert into email_template_part (variant_id, field, position, kind, text, label, fills_from)
				values ($1,'subject',1,'text','Example proposal',null,null),
				($1,'body',1,'fill',null,'Recipient','party.landlord_or_seller_broker.name')`,
				[variant],
			);
		}
		await db.query(
			"insert into knowledge_concept (slug, label, definition, kind) values ($1, $1, 'Example definition', 'clause')",
			[concept],
		);
		const item = randomUUID();
		if (clause) {
			await db.query(
				"insert into knowledge_item (id, kind) values ($1,'company_rule')",
				[item],
			);
			await db.query(
				"insert into knowledge_revision (item_id,title,notes,gate_on) values ($1,'Example approved clause',$2,array['document_draft'])",
				[item, text],
			);
			await db.query(
				"insert into knowledge_source (item_id,version,locator) values ($1,1,'Example clause source')",
				[item],
			);
			await db.query(
				"insert into knowledge_scope (item_id,version,concept) values ($1,1,$2)",
				[item, concept],
			);
			await db.query(
				"insert into knowledge_revision_topic (item_id,version,topic) values ($1,1,'deal_follow_up')",
				[item],
			);
			await db.query(
				"insert into knowledge_concept_link (concept,knowledge_item_id,enforcement) values ($1,$2,'mandatory_read')",
				[concept, item],
			);
			await db.query(
				"select set_config('engine.user_id',$1,true), set_config('engine.job','',true)",
				[owner],
			);
			await db.query(
				"select decide_knowledge_revision($1,1,'draft','proposed',null,null)",
				[item],
			);
			await db.query(
				"select decide_knowledge_revision($1,1,'proposed','approved',knowledge_business_day(),knowledge_business_day())",
				[item],
			);
		}
		await db.query("commit");
		const first = {
			kind: "loi",
			property_id: site,
			counterparty_id: broker,
			offer_id: offer,
		};
		const second = {
			kind: "loi",
			property_id: otherSite,
			counterparty_id: otherBroker,
			offer_id: otherOffer,
		};
		const request = async (body?: object) =>
			app.request(
				`https://engine.example.test/api/engine/deals/${deal}/rfp-loi`,
				body
					? {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(body),
						}
					: {},
				{ DATABASE: { connectionString }, ...bindings },
			);
		const preview = async (selection = first): Promise<RfpLoiPreview> => {
			const response = await request({ action: "preview", ...selection });
			assert.equal(response.status, 200, await response.clone().text());
			return response.json();
		};
		const release = (
			fingerprint: string,
			review = { partner: true, professional: true },
		) => request({ action: "word", ...first, fingerprint, review });
		return {
			onNextWordRead(run: () => Promise<void>) {
				onWordRead = async () => {
					onWordRead = undefined;
					await run();
				};
			},
			deal,
			client,
			replacement,
			first,
			second,
			item,
			concept,
			text,
			request,
			preview,
			release,
		};
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("an unresolved mandated clause blocks Word and email release", async () => {
	const f = await fixture({ clause: false });
	const result = await f.preview();
	assert.ok(
		result.blockers.some(
			({ code, label }) => code === "missing_clause" && label === f.concept,
		),
	);
	assert.equal((await f.release(result.fingerprint)).status, 422);
	const email = await f.request({
		action: "email",
		...f.first,
		fingerprint: result.fingerprint,
		review: { partner: true, professional: true },
	});
	assert.equal(email.status, 422);
});

test("a deal without a signed ETL or waiver blocks release with the ETL label", async () => {
	const f = await fixture();
	await db.query(`begin; set local engine.job = 'old_system';
		delete from document where deal_id = '${f.deal}' and kind = 'signed_representation_agreement';
		commit;`);
	const result = await f.preview();
	assert.ok(
		result.blockers.some(
			({ code, label }) =>
				code === "representation_unconfirmed" &&
				label === "Signed ETL or partner waiver",
		),
	);
	assert.equal((await f.release(result.fingerprint)).status, 422);
});

test("a required knowledge rule awaiting approval blocks release", async () => {
	const f = await fixture();
	const awaiting = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into knowledge_item (id, kind) values ('${awaiting}', 'company_rule');
		insert into knowledge_concept_link (concept, knowledge_item_id, enforcement)
			values ('${f.concept}', '${awaiting}', 'mandatory_read');
		commit;`);
	const result = await f.preview();
	assert.ok(result.blockers.some(({ code }) => code === "missing_rule"));
	assert.equal((await f.release(result.fingerprint)).status, 422);
});

test("replacing the client entity invalidates the reviewed package", async () => {
	const f = await fixture();
	const first = await f.preview();
	assert.deepEqual(first.blockers, []);
	await db.query(`begin; set local engine.job = 'old_system';
		delete from deal_party where (deal_id, party_id, role) = ('${f.deal}', '${f.client}', 'client');
		insert into deal_party (deal_id, party_id, role) values ('${f.deal}', '${f.replacement}', 'client');
		commit;`);
	const current = await f.preview();
	assert.equal(current.client_entity?.name, "Example Replacement LLC");
	assert.notEqual(current.fingerprint, first.fingerprint);
	assert.equal((await f.release(first.fingerprint)).status, 409);
});

test("an entity change during the Word template read also invalidates release", async () => {
	const f = await fixture();
	const preview = await f.preview();
	f.onNextWordRead(async () => {
		await db.query(`begin; set local engine.job = 'old_system';
			update party set name = 'Example Corrected Practice LLC' where id = '${f.client}';
			commit;`);
	});
	assert.equal((await f.release(preview.fingerprint)).status, 409);
	assert.equal(
		(await f.preview()).client_entity?.name,
		"Example Corrected Practice LLC",
	);
});

test("saving a Word draft does not create submission evidence or advance the milestone", async () => {
	const f = await fixture();
	const result = await f.preview();
	const response = await f.release(result.fingerprint);
	assert.equal(response.status, 200, await response.clone().text());
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	assert.equal(
		response.headers.get("content-disposition"),
		'attachment; filename="LOI draft.docx"',
	);
	const bytes = Buffer.from(await response.arrayBuffer());
	assert.equal(await isCompleteWordDocument(bytes), true);
	const xml = (
		await openXmlPart(openXmlPackage(bytes)?.get(wordPart))
	).toString();
	assert.match(xml, /Example Practice LLC/);
	assert.match(xml, /Example approved delivery clause/);
	assert.doesNotMatch(
		xml,
		/Sample Lane|Other Broker|internal term|confidential negotiation/,
	);
	const { rows } = await db.query(
		`select
		(select count(*)::int from document where deal_id = $1 and kind = 'loi') as drafts,
		(select count(*)::int from deal_todo_progress where deal_id = $1 and todo_key = 'loi_submission') as submissions`,
		[f.deal],
	);
	assert.deepEqual(rows, [{ drafts: 0, submissions: 0 }]);
});

test("property, counterparty and exact round scope every preview and draft", async () => {
	const f = await fixture();
	const list = await f.request();
	assert.equal(list.status, 200);
	assert.partialDeepStrictEqual(await list.json(), {
		targets: [
			{ property_id: f.first.property_id },
			{ property_id: f.second.property_id },
		],
	});
	const first = await f.preview();
	const second = await f.preview(f.second);
	assert.equal(first.recipient?.email, "first@example.test");
	assert.equal(second.recipient?.email, "other@example.test");
	assert.equal(first.economics.rent_per_sf_yr, "31.00");
	assert.equal(second.economics.rent_per_sf_yr, "44.00");
	assert.equal(first.expiry, "2099-07-01");
	assert.equal(second.expiry, "2099-08-01");
	assert.deepEqual(
		first.offer_documents.map(({ name }) => name),
		["Example first floor plan.pdf"],
	);
	assert.deepEqual(
		second.offer_documents.map(({ name }) => name),
		["Example other floor plan.pdf"],
	);
	const email = await f.request({
		action: "email",
		...f.first,
		fingerprint: first.fingerprint,
		review: { partner: true, professional: true },
	});
	assert.equal(email.status, 200);
	assert.deepEqual(await email.json(), {
		recipient: { name: "Example First Broker", email: "first@example.test" },
		subject: "Example proposal",
		body: "Example First Broker",
	});
	assert.deepEqual(
		first.clauses.map(({ item_id, version, concept }) => ({
			item_id,
			version,
			concept,
		})),
		[{ item_id: f.item, version: 1, concept: f.concept }],
	);
	assert.doesNotMatch(
		JSON.stringify(first),
		/Sample Lane|Other Broker|other@example.test|other private term|confidential negotiation/,
	);
	assert.doesNotMatch(
		JSON.stringify(second),
		/Example Way|First Broker|first@example.test|internal term|confidential negotiation/,
	);
	assert.equal(
		(
			await f.request({
				action: "preview",
				...f.first,
				offer_id: f.second.offer_id,
			})
		).status,
		404,
	);
	assert.equal(
		(
			await f.request({
				action: "preview",
				...f.first,
				property_id: f.second.property_id,
			})
		).status,
		404,
	);
});

test("missing values and applicable reviews remain explicit before release", async () => {
	const clean = await fixture();
	const result = await clean.preview();
	assert.deepEqual(result.reviews, ["partner", "counsel", "construction"]);
	assert.equal(
		(
			await clean.release(result.fingerprint, {
				partner: false,
				professional: true,
			})
		).status,
		422,
	);
	assert.equal(
		(
			await clean.release(result.fingerprint, {
				partner: true,
				professional: false,
			})
		).status,
		422,
	);
	const f = await fixture({ missingSlot: true });
	const preview = await f.preview();
	assert.ok(
		preview.blockers.some(
			({ code, label }) => code === "missing_slot" && label === "Suite number",
		),
	);
	assert.equal((await f.release(preview.fingerprint)).status, 422);
});
