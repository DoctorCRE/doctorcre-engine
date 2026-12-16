import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import type pg from "pg";
import { z } from "zod";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import {
	voiceReceipt as receipt,
	voiceCandidates,
} from "../shared/doc-voice.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork, finishDocJudgment } from "./doc-queue.ts";
import { voiceMail } from "./doc-voice.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { partnerApp } from "./worker.ts";

const origin = "https://app.example.test";
const secret = randomBytes(32).toString("hex");
const owner = randomUUID();
const other = randomUUID();
const unrelated = randomUUID();
const mine = randomUUID();
const theirs = randomUUID();
const copied = randomUUID();
const absent = randomUUID();
const unsplit = randomUUID();
const example = {
	audience: "client",
	purpose: "reply",
	sample: "  A short question.\nA clear next step.  ",
};
const reviewed = {
	kind: "example",
	...example,
	sample: "One question per paragraph.",
};
const profile = { kind: "profile", sample: "Use plain language." };
const selection = (activity_id: string) => ({
	action: "select",
	idempotency_key: randomUUID(),
	activity_id,
	sent_by_me: true,
	...example,
});
const approve = (reviewed: object) => ({
	action: "approve",
	idempotency_key: randomUUID(),
	reviewed,
});
const withdraw = (scope: string, id: string) => ({
	action: "withdraw",
	idempotency_key: randomUUID(),
	scope,
	id,
});

async function seed(db: pg.Client) {
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id,kind,name) values
			('${owner}','person','Example One'), ('${other}','person','Example Two'), ('${unrelated}','person','Example Three');
		insert into app_user (id,slug,is_account_partner) values
			('${owner}','joe',true), ('${other}','dell',true), ('${unrelated}','former',false);
		insert into party_email (party_id,address,label) values
			('${owner}','one@example.test','work'), ('${other}','two@example.test','work');
		insert into activity (id,kind,happened_at)
			select id,'email','2026-01-02T12:00Z' from unnest(array['${mine}','${theirs}','${absent}','${copied}','${unsplit}']::uuid[]) id;
		insert into email (activity_id,message_id,conversation_id,sender,subject,body,authored,history)
			select id,id::text,'same',sender,'Meeting',words || E'\\n> earlier',words,'> earlier'
			from (values ('${mine}'::uuid,'one@example.test','First voice'), ('${theirs}','two@example.test','Second voice'),
				('${absent}','one@example.test','Unfiled'), ('${copied}','two@example.test','Copy')) as m(id,sender,words);
		insert into email (activity_id,message_id,conversation_id,sender,subject,body)
			values ('${unsplit}','unsplit','same','one@example.test','Unsplit','Original and history');
		insert into email_mailbox values ('${mine}','${owner}'), ('${theirs}','${other}'),
			('${copied}','${owner}'), ('${unsplit}','${owner}');
		insert into activity (kind,happened_at) select 'email','2026-02-01' from generate_series(1,32);
		insert into email (activity_id,message_id,sender,subject,body)
			select id,id::text,case when row_number() over () <= 16 then 'two@example.test' else 'one@example.test' end,
				case when row_number() over () <= 16 then 'Meeting' else 'Extra batch' end,'Bulk' from activity where happened_at='2026-02-01';
		insert into email_mailbox select activity_id,'${owner}' from email where body='Bulk';
		insert into activity_about (activity_id,party_id) select activity_id,'${unrelated}' from email;
		commit`);
}

async function fixture(t: TestContext, upgrade: boolean) {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const { db, connectionString } = copy;
	if (upgrade) {
		await db.query(
			"drop table if exists doc_voice_private,doc_voice_house,doc_voice_curator",
		);
		await db.query(await readSchema("add-doc-voice.sql"));
	}
	await seed(db);
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`insert into doctorcre_auth."user" (id,partner_user_id,name,email,"emailVerified","createdAt","updatedAt")
		select slug,id,'Example',slug || '@example.test',true,now(),now() from app_user where is_account_partner;
		insert into doctorcre_auth.account (id,"userId","providerId","accountId","createdAt","updatedAt")
		select id,id,'google',id,now(),now() from doctorcre_auth."user"`);
	async function client(slug: string, readOnly = false) {
		const token = randomUUID();
		await db.query(
			`insert into doctorcre_auth.session
			(id,"userId",token,origin,"csrfToken","googleAuthenticatedAt","createdAt","expiresAt","updatedAt",read_only)
			values ($1,$2,$1,$3,'example',now(),now(),now()+interval '15 minutes',now(),$4)`,
			[token, slug, origin, readOnly],
		);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return async (
			path: string,
			body?: unknown,
			status = 200,
			headers: Record<string, string> = {},
		) => {
			const res = await partnerApp.request(
				`${origin}/api/engine/doc/voice${path}`,
				{
					headers: {
						Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
						Origin: origin,
						"Sec-Fetch-Site": "same-origin",
						"x-carr-csrf": "example",
						"Content-Type": "application/json",
						...headers,
					},
					...(body !== undefined && {
						method: "POST",
						body: typeof body === "string" ? body : JSON.stringify(body),
					}),
				},
				{
					DATABASE_WRITER: { connectionString },
					PARTNER_AUTH_DATABASE: { connectionString },
					PARTNER_APP_ORIGIN: origin,
					PARTNER_AUTH_SECRET: secret,
				},
			);
			assert.equal(res.headers.get("Cache-Control"), "no-store");
			assert.equal(
				res.status,
				status,
				`${path} expected ${status}, received ${res.status}`,
			);
			return res.json<unknown>();
		};
	}
	const designate = () =>
		db.query("insert into doc_voice_curator (user_id) values ($1)", [owner]);
	return {
		db,
		connectionString,
		designate,
		joe: await client("joe"),
		dell: await client("dell"),
		viewer: await client("joe", true),
	};
}

for (const [label, history] of [
	["clean text", ""],
	["quoted line", "> Can we meet?"],
	["reply attribution", "On Monday, Example wrote:\nCan we meet?"],
	["original message", "-----Original Message-----\nCan we meet?"],
	["forwarded message", "Begin forwarded message:\nCan we meet?"],
	["Outlook headers", "From: Example\r\nSent: Monday\r\nCan we meet?"],
] as const) {
	test(`voice preview after a completed mail split with ${label}`, async (t) => {
		const { db, connectionString, joe } = await fixture(t, false);
		const reply = "Thursday works if a > b.";
		const authored = history ? [reply, history] : [reply];
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query("update email set body=$1 where activity_id=$2", [
			authored.join("\n\n"),
			unsplit,
		]);
		await db.query(`set local engine.job='mail_capture'; set local engine.user_id='${owner}';
			select queue_email_split('${unsplit}'); commit`);
		const work = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			claimDocWork(tx, owner, "mac_with_split"),
		);
		assert.ok(work && work.kind === "email_split");
		assert.equal(work.activity_id, unsplit);
		const status = await docLinkOwnerTransaction(
			connectionString,
			owner,
			(tx) =>
				finishDocJudgment(tx, owner, work.claim_id, {
					kind: "answered",
					result: { authored },
				}),
		);
		assert.equal(status, 204);
		assert.deepEqual(await joe("/preview", { activity_id: unsplit }), {
			authored: history ? null : reply,
		});
	});
}

for (const upgrade of [false, true]) {
	const path = upgrade ? "upgrade" : "fresh";
	test(`${path}: only the sender's own mailbox qualifies, even in the same conversation`, async (t) => {
		const { joe, dell, db } = await fixture(t, upgrade);
		for (const [request, id, words, hidden] of [
			[joe, mine, "First voice", theirs],
			[dell, theirs, "Second voice", mine],
		] as const) {
			assert.deepEqual(await request("/candidates", { query: "meETing" }), {
				items: [
					{
						activity_id: id,
						subject: "Meeting",
						happened_at: "2026-01-02T12:00:00.000Z",
					},
				],
			});
			assert.deepEqual(await request("/preview", { activity_id: id }), {
				authored: words,
			});
			for (const activity_id of [hidden, copied, absent, randomUUID()]) {
				await request("/preview", { activity_id }, 404);
				await request("", selection(activity_id), 404);
			}
		}
		assert.deepEqual(await joe("/preview", { activity_id: unsplit }), {
			authored: null,
		});
		assert.deepEqual(await joe("/candidates", { query: "%" }), { items: [] });
		assert.equal((await db.query("select from save_receipt")).rowCount, 0);
		const batch = await joe("/candidates", { query: "batch" });
		assert.equal(voiceCandidates.parse(batch).items.length, 15);
		await db.query(
			`begin;set local engine.job='old_system'; delete from party_email where party_id='${owner}';commit`,
		);
		await joe("/preview", { activity_id: mine }, 404);
		await joe("", selection(mine), 404);
	});

	test(`${path}: immutable private choices and separately reviewed house rows have ID-only receipts`, async (t) => {
		const { joe, dell, db, designate } = await fixture(t, upgrade);
		const empty = { curator: false, personal: [], house: [] };
		assert.deepEqual(await joe(""), empty);
		await joe("", approve(profile), 403);
		const choose = selection(mine);
		const personal = receipt.parse(await joe("", choose));
		assert.notEqual(personal.id, mine);
		assert.notEqual(personal.id, choose.idempotency_key);
		assert.deepEqual(await joe("", choose), personal);
		assert.equal(
			z
				.object({ error: z.string() })
				.parse(await joe("", { ...choose, sample: "Changed" }, 409)).error,
			"key_reuse",
		);
		await joe("", selection(mine), 409);
		await dell("", { ...choose, activity_id: theirs }, 409);
		await dell("", withdraw("personal", personal.id), 404);
		assert.deepEqual(await dell(""), empty);
		await designate();
		const publish = approve(reviewed);
		const shared = receipt.parse(await joe("", publish));
		assert.deepEqual(await joe("", publish), shared);
		const house = [{ ...reviewed, ...shared }];
		assert.deepEqual(
			(await db.query("select * from doc_voice_house")).rows,
			house,
		);
		assert.deepEqual(await joe(""), {
			curator: true,
			personal: [{ ...personal, ...example, activity_id: mine }],
			house,
		});
		assert.deepEqual(await dell(""), { ...empty, house });
		await dell("", approve(profile), 403);
		await dell("", withdraw("house", shared.id), 403);
		const remove = withdraw("personal", personal.id);
		assert.deepEqual(await joe("", remove), personal);
		assert.deepEqual(await joe("", remove), personal);
		await joe("", withdraw("personal", personal.id), 404);
		assert.deepEqual(await joe(""), { ...empty, curator: true, house });
		assert.deepEqual(await joe("", withdraw("house", shared.id)), shared);
		const first = receipt.parse(await joe("", approve(profile)));
		await joe("", approve(profile), 409);
		assert.deepEqual(await dell(""), {
			...empty,
			house: [{ ...profile, ...first }],
		});
		assert.deepEqual(await joe("", withdraw("house", first.id)), first);
		const replacement = receipt.parse(await joe("", approve(profile)));
		assert.notEqual(replacement.id, first.id);
		const receipts = await db.query(
			"select answer,knowledge_user_id from save_receipt where verb='doc-voice'",
		);
		assert.equal(receipts.rowCount, 7);
		for (const row of receipts.rows) {
			assert.equal(row.knowledge_user_id, owner);
			receipt.parse(row.answer);
		}
		assert.equal(
			(await db.query("select from change where table_name like 'doc_voice_%'"))
				.rowCount,
			0,
		);
	});

	test(`${path}: refuse forbidden modes before parsing, reject malformed inputs without receipts`, async (t) => {
		const { joe, viewer, db } = await fixture(t, upgrade);
		for (const [suffix, body] of [
			["", undefined],
			["", "{"],
			["/candidates", "{"],
			["/preview", "{"],
		] as const) {
			await joe(`${suffix}?cover=dell`, body, 403);
			await joe(suffix, body, 403, { "Engine-Job": "old_system" });
			await viewer(suffix, body, 403);
		}
		const choose = selection(mine);
		for (const body of [
			"{",
			null,
			[],
			{ ...choose, sent_by_me: undefined },
			{ ...choose, sent_by_me: false },
			{ ...choose, owner_user_id: other },
			{ ...choose, activity_id: mine.replaceAll("-", "") },
			{ ...choose, idempotency_key: "bad" },
			{ ...choose, purpose: "other" },
			{ ...choose, audience: "buyer" },
			{ ...choose, sample: " \t" },
			{ ...choose, sample: "a".repeat(1201) },
			{ ...choose, sample: "\0" },
			approve({ ...reviewed, activity_id: mine }),
			approve({ ...profile, audience: "other" }),
			approve({ kind: "example", sample: "x" }),
			withdraw("personal", "bad"),
			withdraw("all", mine),
		])
			await joe("", body, 400);
		await joe("", choose, 400, { "Content-Type": "text/plain" });
		await joe("?owner=any", undefined, 400);
		for (const body of [
			{ query: "" },
			{ query: " ".repeat(2) },
			{ query: "a".repeat(121) },
			{ query: "ok", limit: 2 },
		])
			await joe("/candidates", body, 400);
		await joe("/preview", { activity_id: mine, owner }, 400);
		await joe(
			"/preview",
			{ activity_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" },
			400,
		);
		assert.equal((await db.query("select from save_receipt")).rowCount, 0);
	});

	test(`${path}: RLS isolates partners, jobs and unstamped calls, mailbox removal withdraws only its selection`, async (t) => {
		const { db, joe, dell, designate, connectionString } = await fixture(
			t,
			upgrade,
		);
		await designate();
		const personal = receipt.parse(await joe("", selection(mine)));
		const independent = receipt.parse(await dell("", selection(theirs)));
		const shared = receipt.parse(await joe("", approve(reviewed)));
		for (const stamp of [
			{ user: "joe" },
			{ user: "dell" },
			{ user: "former" },
			{ job: "old_system", for_user: "joe" },
			undefined,
		]) {
			await nextTransaction(connectionString, "save", async (tx) => {
				if (stamp) await stampNextSave(tx, stamp);
				for (const [slug, user, id] of [
					["joe", owner, mine],
					["dell", other, theirs],
				] as const) {
					const rows = await voiceMail(tx, user)
						.select("e.activity_id")
						.where("e.conversation_id", "=", "same")
						.where("e.subject", "=", "Meeting")
						.execute();
					assert.deepEqual(
						rows,
						stamp?.user === slug ? [{ activity_id: id }] : [],
					);
				}
			});
		}
		for (const [actor, job] of [
			[other, ""],
			[unrelated, ""],
			[owner, "old_system"],
			["", ""],
		] as const) {
			await db.query(
				`set role engine; set engine.user_id='${actor}'; set engine.job='${job}'`,
			);
			assert.equal(
				(await db.query("select from doc_voice_curator")).rowCount,
				0,
			);
			assert.deepEqual(
				(await db.query("select id from doc_voice_private")).rows,
				actor === other ? [independent] : [],
			);
			assert.deepEqual(
				(await db.query("select id from doc_voice_house")).rows,
				actor === other ? [shared] : [],
			);
			assert.equal(
				(
					await db.query("delete from doc_voice_private where id=$1", [
						personal.id,
					])
				).rowCount,
				0,
			);
			assert.equal((await db.query("delete from doc_voice_house")).rowCount, 0);
			assert.equal(
				(
					await db.query(
						"select from save_receipt where knowledge_user_id=$1",
						[owner],
					)
				).rowCount,
				0,
			);
			await assert.rejects(
				db.query(
					"insert into doc_voice_house (kind,sample) values ('profile','Text')",
				),
				{ code: "42501" },
			);
		}
		await db.query(`set role engine;set engine.user_id='${owner}'`);
		for (const statement of [
			"update doc_voice_private set sample='Replacement'",
			"update doc_voice_house set sample='Replacement'",
			"delete from doc_voice_curator",
			"insert into doc_voice_curator (user_id) values (knowledge_partner())",
		])
			await assert.rejects(db.query(statement), { code: "42501" });
		await db.query(`set role engine_reader;set engine.user_id='${owner}'`);
		for (const table of [
			"doc_voice_curator",
			"doc_voice_private",
			"doc_voice_house",
		])
			await assert.rejects(db.query(`select from ${table}`), { code: "42501" });
		await db.query(
			`reset role;set engine.job='old_system';delete from email_mailbox where activity_id='${mine}'`,
		);
		assert.equal(
			(
				await db.query("select from doc_voice_private where id=$1", [
					personal.id,
				])
			).rowCount,
			0,
		);
		assert.deepEqual(await dell(""), {
			curator: false,
			personal: [{ ...independent, ...example, activity_id: theirs }],
			house: [{ ...shared, ...reviewed }],
		});
		await joe("/preview", { activity_id: mine }, 404);
		await joe("", selection(mine), 404);
	});
}

test("upgrade and replay preserve the fresh voice catalog, profile index and existing selections", async (t) => {
	const { db, joe } = await fixture(t, false);
	async function metadata() {
		const catalog = (await readOntologyCatalog(db)).filter((row) =>
			row.object.startsWith("next.doc_voice_"),
		);
		const indexes = await db.query(
			"select indexdef from pg_indexes where schemaname='next' and tablename like 'doc_voice_%' order by indexname",
		);
		return { catalog, indexes: indexes.rows };
	}
	const fresh = await metadata();
	assert.equal(fresh.indexes.length, 5);
	await db.query(
		"drop table doc_voice_private,doc_voice_house,doc_voice_curator",
	);
	const migration = await readSchema("add-doc-voice.sql");
	await db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	const saved = await joe("", selection(mine));
	await db.query(migration);
	assert.deepEqual(await metadata(), fresh);
	assert.deepEqual((await db.query("select id from doc_voice_private")).rows, [
		saved,
	]);
});
