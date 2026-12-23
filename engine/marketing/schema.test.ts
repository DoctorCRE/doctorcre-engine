import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "../test-copy.ts";

const { db, setup, cleanup } = copyTest();
const id = (n: number) =>
	`10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const otherPartner = id(2);
const linkedin = id(3);
const facebook = id(4);
const instagram = id(5);
const template = id(6);
const photo = id(7);
const png = id(8);
const sourceItem = id(9);
const x = id(10);
const company = id(11);
const nonPartner = id(12);

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner One'),
			('${otherPartner}', 'person', 'Example Partner Two'),
			('${company}', 'company', 'Example Company'),
			('${nonPartner}', 'person', 'Example User');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true), ('${otherPartner}', 'partner_b', true),
			('${nonPartner}', 'example_user', default);
		insert into social_account (id, owner_party_id, platform, handle) values
			('${linkedin}', '${partner}', 'linkedin', 'example-one'),
			('${facebook}', '${partner}', 'facebook', 'example-two'),
			('${instagram}', '${partner}', 'instagram', 'example-three'),
			('${x}', '${partner}', 'x', 'example-four');
		insert into document (id, name, r2_key, content_type) values
			('${photo}', 'Example photo', 'example.jpg', 'image/jpeg'),
			('${png}', 'Example PNG', 'example.png', 'image/png');
		insert into design_template (id, name, format) values ('${template}', 'Example card', 'photo');
		insert into knowledge_item (id, kind) values ('${sourceItem}', 'company_rule');
		set role engine;
		set engine.job = 'intake';
	`);
});
after(cleanup);

async function check() {
	await db.query("set constraints all immediate");
	await db.query("set constraints all deferred");
}

function transaction(run: () => Promise<void>) {
	return async () => {
		await db.query("begin");
		try {
			await run();
		} finally {
			await db.query("rollback");
		}
	};
}

async function catalog(db: ReturnType<typeof copyTest>["db"]) {
	return (
		await db.query(`select
			array(select c.relname || ':' || coalesce(c.relacl::text, '')
				from pg_class c where c.relnamespace = 'next'::regnamespace and c.relkind = 'r'
				order by c.relname) as tables,
			array(select c.relname || ':' || a.attname || ':' || format_type(a.atttypid, a.atttypmod)
				|| ':' || a.attnotnull || ':' || a.attgenerated::text || ':'
				|| coalesce(pg_get_expr(d.adbin, d.adrelid), '') || ':' || coalesce(a.attacl::text, '')
				from pg_class c join pg_attribute a on a.attrelid = c.oid
				left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
				where c.relnamespace = 'next'::regnamespace and c.relkind = 'r'
				and a.attnum > 0 and not a.attisdropped order by c.relname, a.attnum) as columns,
			array(select conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid)
				from pg_constraint where connamespace = 'next'::regnamespace
				order by conrelid::regclass::text, conname) as constraints,
			array(select pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid
				where c.relnamespace = 'next'::regnamespace and not t.tgisinternal
				order by c.relname, t.tgname) as triggers,
			array(select indexdef from pg_indexes where schemaname = 'next' order by tablename, indexname) as indexes,
			array(select pg_get_functiondef(oid) from pg_proc where pronamespace = 'next'::regnamespace
				and proname in ('post_blotato_before_engine_publishes_from', 'social_account_one_publisher', 'posts_at_day_7',
					'post_status_moves', 'post_visual_revision_holds_post', 'post_flagged_never_scheduled', 'marketing_guidance')
				order by proname) as publishing_functions,
			array(select platform || ':' || format from platform_format order by platform, format) as formats`)
	).rows[0];
}

// The schema before partners could pause posts and ask for slides to be redrawn (#2397).
const beforeQueueReview = `
	drop table post_visual_revision;
	drop trigger post_visual_revision_holds_post on post;
	drop function post_visual_revision_holds_post();
	alter table post drop column paused_at;
	revoke update (scheduled_at) on post from engine;
	revoke update (document_id, content_type) on post_media from engine;
	create or replace function post_status_moves() returns trigger
	language plpgsql as $$
	begin
		if not (case tg_op
			when 'INSERT' then new.status not in ('publishing', 'cancelled')
			else old.status = new.status
				or old.status = 'drafted' and new.status in ('scheduled', 'cancelled')
				or old.status = 'scheduled' and (new.status in ('publishing', 'cancelled')
					or new.status = 'drafted' and cardinality(new.approval_reasons) > 0)
				or old.status = 'publishing' and new.status in ('published', 'failed')
		end) then
			raise exception 'post status cannot move from its previous state'
				using errcode = 'check_violation', constraint = 'post_status_moves';
		end if;
		return new;
	end $$;
	drop trigger post_engine_publishes_from on post;
	create trigger post_engine_publishes_from before insert or update of status, external_publisher on post
		for each row when (new.external_publisher is null and new.status in ('scheduled', 'publishing'))
		execute function post_engine_publishes_from();
	drop trigger post_rotation on post_media;
	create constraint trigger post_rotation after insert on post_media
		deferrable initially deferred for each row execute function post_rotation();
`;

test("the queue review migration matches the fresh schema and repeats as a no-op", async () => {
	const { db, setup, cleanup } = copyTest();
	const migration = await readSchema("add-marketing-queue-review.sql");
	try {
		await setup();
		const fresh = await catalog(db);
		await db.query("alter table post drop column guidance_hash");
		await db.query(beforeQueueReview);
		assert.notDeepEqual(await catalog(db), fresh);
		await db.query(migration);
		await db.query(await readSchema("add-marketing-guidance.sql"));
		await db.query(
			await readSchema("add-marketing-house-writing-guidance.sql"),
		);
		assert.deepEqual(await catalog(db), fresh);
		await db.query(migration);
		assert.deepEqual(await catalog(db), fresh);
	} finally {
		await cleanup();
	}
});

test("the house writing guidance migration replaces the previous function and repeats as a no-op", async () => {
	const { db, setup, cleanup } = copyTest();
	const migration = await readSchema(
		"add-marketing-house-writing-guidance.sql",
	);
	try {
		await setup();
		const fresh = await catalog(db);
		await db.query(await readSchema("add-marketing-guidance.sql"));
		assert.notDeepEqual(await catalog(db), fresh);
		await db.query(migration);
		assert.deepEqual(await catalog(db), fresh);
		await db.query(migration);
		assert.deepEqual(await catalog(db), fresh);
	} finally {
		await cleanup();
	}
});

test("the direct publishing migration matches the fresh schema and rolls back a repeat", async () => {
	const { db, setup, cleanup } = copyTest();
	const migration = await readSchema("add-direct-publishing.sql");
	try {
		await setup();
		const fresh = await catalog(db);
		// Recreate the pre-migration shape without relying on Git history in CI.
		await db.query(`
			${beforeQueueReview}
			alter table post drop column guidance_hash;
			drop table brand_term;
			drop trigger post_blotato_before_engine_publishes_from on post;
			drop trigger social_account_one_publisher on social_account;
			drop function post_blotato_before_engine_publishes_from(), social_account_one_publisher();
			alter table social_account drop column x_owned_by_partner;
			alter table post drop column x_reply_to;
			alter table post_handoff drop constraint post_handoff_action_check,
				add constraint post_handoff_action_check check (action in ('submit', 'cancel'));
			delete from platform_format where (platform, format) = ('facebook', 'photo_set');
			insert into platform_format values ('x', 'video');
		`);
		await db.query(migration);
		await db.query(await readSchema("add-marketing-queue-review.sql"));
		await db.query(await readSchema("add-marketing-guidance.sql"));
		await db.query(
			await readSchema("add-marketing-house-writing-guidance.sql"),
		);
		assert.deepEqual(await catalog(db), fresh);
		await assert.rejects(db.query(migration), { code: "42701" });
		await assert.rejects(db.query("select 1"), { code: "25P02" });
		await db.query("rollback");
		assert.deepEqual(await catalog(db), fresh);
	} finally {
		await cleanup();
	}
});

test("the publish-unapproved migration matches the fresh schema and repeats as a no-op", async () => {
	const { db, setup, cleanup } = copyTest();
	const migration = await readSchema("publish-unapproved-marketing-posts.sql");
	try {
		await setup();
		const fresh = await catalog(db);
		await db.query(`
			drop trigger post_flagged_never_scheduled on post;
			drop function post_flagged_never_scheduled();
			create function post_approved_before_scheduled() returns trigger
			language plpgsql as $$
			begin
				return null;
			end $$;
			create constraint trigger post_approved_before_scheduled after insert or update on post
				deferrable initially deferred for each row when (new.status in ('scheduled', 'publishing') and new.approval_mode = 'explicit_required')
				execute function post_approved_before_scheduled();
			create constraint trigger post_approved_before_scheduled after insert on post_text
				deferrable initially deferred for each row execute function post_approved_before_scheduled();
		`);
		assert.notDeepEqual(await catalog(db), fresh);
		await db.query(migration);
		assert.deepEqual(await catalog(db), fresh);
		await db.query(migration);
		assert.deepEqual(await catalog(db), fresh);
	} finally {
		await cleanup();
	}
});

const beforeCutOver = "2027-02-01T11:59:59Z";
const atCutOver = "2027-02-01T12:00:00Z";
const afterCutOver = "2027-02-01T12:00:01Z";

async function moveCutOver(time: string | null) {
	await db.query("set local role none");
	await db.query(
		"update social_account set engine_publishes_from = $1 where id = $2",
		[time, linkedin],
	);
	await db.query("set local role engine");
}

function publisherPost(time: string, publisher: "blotato" | null) {
	return db.query(
		`insert into post (id, social_account_id, platform, format, scheduled_at, external_publisher)
		values ($1, $2, 'linkedin', 'text', $3, $4)`,
		[id(20), linkedin, time, publisher],
	);
}

for (const [time, cutOver, allowed] of [
	[atCutOver, atCutOver, false],
	[afterCutOver, atCutOver, false],
	[beforeCutOver, atCutOver, true],
	[atCutOver, null, true],
] as const) {
	test(
		`Blotato post at ${time} ${allowed ? "saves" : "is refused"} with cut-over ${cutOver}`,
		transaction(async () => {
			await moveCutOver(cutOver);
			if (allowed)
				assert.equal((await publisherPost(time, "blotato")).rowCount, 1);
			else
				await assert.rejects(publisherPost(time, "blotato"), {
					constraint: "post_blotato_before_engine_publishes_from",
				});
		}),
	);
}

for (const update of [
	"external_publisher = 'blotato'",
	`scheduled_at = '${atCutOver}'`,
]) {
	test(
		`updating ${update} cannot put Blotato at the cut-over`,
		transaction(async () => {
			await moveCutOver(atCutOver);
			const changesPublisher = update.startsWith("external_publisher");
			await publisherPost(
				changesPublisher ? atCutOver : beforeCutOver,
				changesPublisher ? null : "blotato",
			);
			await db.query("set local role none");
			await assert.rejects(
				db.query(`update post set ${update} where id = $1`, [id(20)]),
				{
					constraint: "post_blotato_before_engine_publishes_from",
				},
			);
		}),
	);
}

for (const publisher of ["blotato", null] as const) {
	for (const status of [
		"drafted",
		"scheduled",
		"publishing",
		"published",
		"failed",
		"cancelled",
	]) {
		test(
			`moving the cut-over across a ${status} ${publisher ?? "Engine"} post`,
			transaction(async () => {
				await moveCutOver(publisher ? afterCutOver : beforeCutOver);
				await db.query(
					`
					insert into post (id, social_account_id, platform, format, scheduled_at, external_publisher, status, approval_reasons)
					values ($1, $2, 'linkedin', 'text', $3, $4, $5, $6)
				`,
					[
						id(20),
						linkedin,
						atCutOver,
						publisher,
						status === "drafted" ? "drafted" : "scheduled",
						status === "drafted" ? ["new_template"] : [],
					],
				);
				if (["publishing", "published", "failed"].includes(status))
					await db.query(
						"update post set status = 'publishing' where id = $1",
						[id(20)],
					);
				if (status === "published")
					await db.query(
						"update post set status = 'published', platform_post_id = 'example-post', published_at = now() where id = $1",
						[id(20)],
					);
				if (status === "failed" || status === "cancelled")
					await db.query(
						"update post set status = $2, reason = 'Example outcome' where id = $1",
						[id(20), status],
					);
				const snapshot = await db.query(
					"select status from post where id = $1",
					[id(20)],
				);
				assert.deepEqual(snapshot.rows, [{ status }]);
				const move = () => moveCutOver(publisher ? atCutOver : afterCutOver);
				if (["drafted", "scheduled", "publishing"].includes(status)) {
					await assert.rejects(move(), {
						constraint: "social_account_one_publisher",
					});
				} else await move();
			}),
		);
	}
}

test(
	"a live Engine post allows an equal cut-over and prevents clearing it",
	transaction(async () => {
		await moveCutOver(beforeCutOver);
		await publisherPost(atCutOver, null);
		await moveCutOver(atCutOver);
		await assert.rejects(moveCutOver(null), {
			constraint: "social_account_one_publisher",
		});
	}),
);

type DraftOptions = {
	account?: string;
	format?: string;
	idea?: string;
	template?: string;
	reasons?: string[];
	note?: string;
	day?: string;
};

async function addPost(n: number, options: DraftOptions = {}) {
	const reasons = options.reasons ?? [];
	await db.query(
		`
		insert into post (id, social_account_id, platform, format, approval_reasons,
			rotation_override_note, external_publisher, status, scheduled_at, idea_id, design_template_id)
		select $1, id, platform, $3, $4, $5, 'blotato', $6, coalesce($7, now() + interval '2 hours'), $8, $9
		from social_account where id = $2
	`,
		[
			id(n),
			options.account ?? linkedin,
			options.format ?? "text",
			reasons,
			options.note ?? null,
			reasons.length ? "drafted" : "scheduled",
			options.day ?? null,
			options.idea ?? null,
			options.template ?? null,
		],
	);
	await db.query(
		"insert into post_text (post_id, version, body) values ($1, 1, 'Example advice')",
		[id(n)],
	);
}

for (const owner of [company, nonPartner]) {
	test(
		`X refuses a ${owner === company ? "company" : "non-partner"} owner`,
		transaction(async () => {
			await assert.rejects(
				db.query(
					"insert into social_account (platform, owner_party_id, handle) values ('x', $1, 'example-invalid')",
					[owner],
				),
				{ constraint: "social_account_x_personal" },
			);
		}),
	);
}

test(
	"LinkedIn accepts a company owner and Facebook offers photo sets",
	transaction(async () => {
		assert.equal(
			(
				await db.query(
					"insert into social_account (platform, owner_party_id, handle) values ('linkedin', $1, 'example-company')",
					[company],
				)
			).rowCount,
			1,
		);
		await addPost(20, {
			account: facebook,
			format: "photo_set",
			reasons: ["new_template"],
		});
		await medium(20);
		await check();
	}),
);

test(
	"X does not offer video posts",
	transaction(async () => {
		await assert.rejects(addPost(20, { account: x, format: "video" }), {
			constraint: "post_platform_format_fkey",
		});
	}),
);

for (const [account, reply, constraint] of [
	[x, "1870000000000000002", null],
	[x, "abc", "post_x_reply_to_check"],
	[linkedin, "1870000000000000002", "post_reply_only_on_x"],
] as const) {
	test(
		`${account === x ? "X" : "LinkedIn"} ${constraint ? "refuses" : "saves"} reply ID ${reply}`,
		transaction(async () => {
			const save = db.query(
				`
				insert into post (social_account_id, platform, format, scheduled_at, external_publisher, x_reply_to)
				select id, platform, 'text', now() + interval '2 hours', 'blotato', $2 from social_account where id = $1
				returning x_reply_to`,
				[account, reply],
			);
			if (constraint) await assert.rejects(save, { constraint });
			else assert.deepEqual((await save).rows, [{ x_reply_to: reply }]);
		}),
	);
}

test(
	"a handoff saves submit, cancel and prepare actions and refuses others",
	transaction(async () => {
		await addPost(20);
		const save = (action: string) =>
			db.query(
				"insert into post_handoff (post_id, action, text_version, external_id) values ($1, $2, 1, $3)",
				[id(20), action, '{"ids":["example-upload"]}'],
			);
		for (const action of ["submit", "cancel", "prepare"])
			assert.equal((await save(action)).rowCount, 1);
		await assert.rejects(save("send"), {
			constraint: "post_handoff_action_check",
		});
	}),
);

for (const term of ["", " ", " Example", "Example\t", "a".repeat(81)]) {
	test(
		`the owner cannot save brand term ${JSON.stringify(term)}`,
		transaction(async () => {
			await db.query("set local role none");
			await assert.rejects(
				db.query("insert into brand_term values ($1)", [term]),
				{ constraint: "brand_term_term_check" },
			);
		}),
	);
}

for (const statement of [
	"insert into brand_term values ('Example two')",
	"update brand_term set term = 'Example two'",
	"delete from brand_term",
]) {
	test(
		`the engine reads brand terms and cannot ${statement.split(" ")[0]} them`,
		transaction(async () => {
			await db.query(
				"set local role none; insert into brand_term values ('Example one')",
			);
			await db.query("set local role engine");
			assert.deepEqual((await db.query("select term from brand_term")).rows, [
				{ term: "Example one" },
			]);
			await assert.rejects(db.query(statement), { code: "42501" });
		}),
	);
}

async function receipts(n: number, kinds: string[]) {
	await db.query(
		`
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
		select $1, 1, kind, 'example', 1,
			case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
			case when kind = 'ai_writing_detector' then 2 end
		from unnest($2::text[]) kind
	`,
		[id(n), kinds],
	);
}
const standard = ["writing_lint", "compliance_firewall", "ai_writing_detector"];

async function medium(n: number, documentId = photo) {
	await db.query(
		`
		insert into post_media (post_id, format, position, document_id, content_type)
		select p.id, p.format, 1, d.id, d.content_type from post p cross join document d
		where p.id = $1 and d.id = $2
	`,
		[id(n), documentId],
	);
}

async function asPartner(userId = partner) {
	await db.query(
		"select set_config('engine.user_id', $1, true), set_config('engine.job', '', true)",
		[userId],
	);
}

for (const [name, options] of [
	["video", { format: "video" }],
	["unapproved template", { format: "photo", template }],
] as const) {
	test(
		`the database requires a reason for ${name}`,
		transaction(async () => {
			await addPost(20, options);
			await receipts(20, standard);
			await assert.rejects(check(), { constraint: "post_approval_reasons" });
		}),
	);
}

test(
	"auto-window posts require a detector receipt",
	transaction(async () => {
		await addPost(20);
		await receipts(20, standard.slice(0, 2));
		await assert.rejects(check(), { constraint: "post_checked_before_auto" });
	}),
);

test(
	"auto-window posts with media require visual checks",
	transaction(async () => {
		await addPost(20, { format: "photo" });
		await medium(20);
		await receipts(20, [...standard, "visual_layout"]);
		await assert.rejects(check(), { constraint: "post_checked_before_auto" });
	}),
);

for (const kind of ["ai_writing_detector", "visual_critic"]) {
	test(
		`the latest flagged ${kind} needs a matching approval reason`,
		transaction(async () => {
			await addPost(20, { reasons: ["new_template"] });
			await receipts(20, [kind]);
			await db.query(
				`
			insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count)
			values ($1, 1, $2, 'example', 2, 'flagged', 0.6, 0.3, 50)
		`,
				[id(20), kind],
			);
			await assert.rejects(check(), { constraint: "post_approval_reasons" });
		}),
	);
}

test(
	"a passing rewrite replaces the flagged attempt for intake",
	transaction(async () => {
		await addPost(20);
		await receipts(20, standard.slice(0, 2));
		await db.query(
			`
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count)
		values ($1, 1, 'ai_writing_detector', 'example', 1, 'flagged', 0.6, 0.3, 50),
			($1, 1, 'ai_writing_detector', 'example', 2, 'passed', 0.3, 0.3, 50)
	`,
			[id(20)],
		);
		await check();
	}),
);

for (const [result, score, words] of [
	["passed", 0.6, 50],
	["flagged", 0.2, 50],
	["not_scored_short", null, 40],
	["not_scored_short", 0.1, 39],
] as const) {
	test(
		`detector rejects ${result} at ${words} words with score ${score}`,
		transaction(async () => {
			await addPost(20, { reasons: ["new_template"] });
			await assert.rejects(
				db.query(
					`
			insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, score, threshold, word_count)
			values ($1, 1, 'ai_writing_detector', 'example', 1, $2, $3, 0.3, $4)
		`,
					[id(20), result, score, words],
				),
				{ constraint: "post_quality_check_result" },
			);
		}),
	);
}

test(
	"an Instagram photo accepts JPEG but refuses PNG",
	transaction(async () => {
		await addPost(20, {
			account: instagram,
			format: "photo_set",
			reasons: ["new_template"],
		});
		await medium(20);
		await check();
		await addPost(21, {
			account: instagram,
			format: "photo",
			reasons: ["new_template"],
		});
		await assert.rejects(medium(21, png), {
			constraint: "post_media_instagram_jpeg",
		});
	}),
);

test(
	"a drafted post cannot jump to publishing directly, and a non-flagged draft can move to scheduled without partner approval",
	transaction(async () => {
		await addPost(20, { reasons: ["new_template"] });
		await db.query("savepoint before_claim");
		await assert.rejects(
			db.query("update post set status = 'publishing' where id = $1", [id(20)]),
			{
				constraint: "post_status_moves",
			},
		);
		await db.query("rollback to before_claim");
		await db.query("update post set status = 'scheduled' where id = $1", [
			id(20),
		]);
		await check();
	}),
);

for (const flag of ["quality_warning", "ai_detector_warning"] as const) {
	test(
		`a post carrying ${flag} cannot be scheduled or published even after partner approval`,
		transaction(async () => {
			await addPost(20, { reasons: [flag] });
			await asPartner();
			await approve(20, 1);
			await db.query("savepoint before_schedule");
			await assert.rejects(
				db.query("update post set status = 'scheduled' where id = $1", [
					id(20),
				]),
				{ constraint: "post_flagged_never_scheduled" },
			);
			await db.query("rollback to before_schedule");
			await assert.rejects(
				db.query(
					`insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
					values ($1, $2, 'linkedin', 'text', '2027-01-12T15:00:00Z', 'scheduled', array[$3], 'blotato')`,
					[id(21), linkedin, flag],
				),
				{ constraint: "post_flagged_never_scheduled" },
			);
		}),
	);
}

function approve(n: number, version: number) {
	return db.query(
		"insert into post_review (post_id, outcome, text_version) values ($1, 'approved', $2)",
		[id(n), version],
	);
}

test(
	"a job impersonating a partner and the other account's partner cannot approve",
	transaction(async () => {
		await addPost(20, { reasons: ["new_template"] });
		await db.query("select set_config('engine.user_id', $1, true)", [partner]);
		await db.query("savepoint before_approval");
		await assert.rejects(approve(20, 1), {
			constraint: "post_review_approved_by_partner",
		});
		await db.query("rollback to before_approval");
		await asPartner(otherPartner);
		await assert.rejects(approve(20, 1), {
			constraint: "post_review_approved_by_partner",
		});
	}),
);

test(
	"editing an approved scheduled post records the new version and allows re-approval",
	transaction(async () => {
		await addPost(20, { reasons: ["new_template"] });
		await asPartner();
		await approve(20, 1);
		await db.query("update post set status = 'scheduled' where id = $1", [
			id(20),
		]);
		await check();
		await db.query("savepoint before_duplicate");
		await assert.rejects(approve(20, 1), {
			constraint: "post_review_post_id_outcome_text_version_key",
		});
		await db.query("rollback to before_duplicate");
		const edit =
			"insert into post_text (post_id, version, body) values ($1, 2, 'Example edit')";
		await db.query(edit, [id(20)]);
		await db.query("update post set status = 'drafted' where id = $1", [
			id(20),
		]);
		await db.query(
			"insert into post_review (post_id, outcome, text_version) values ($1, 'edited', 2)",
			[id(20)],
		);
		await check();
		await approve(20, 2);
		await db.query("update post set status = 'scheduled' where id = $1", [
			id(20),
		]);
		await check();
	}),
);

test(
	"auto-window posts cannot return to drafted",
	transaction(async () => {
		await addPost(20);
		await receipts(20, standard);
		await check();
		await assert.rejects(
			db.query("update post set status = 'drafted' where id = $1", [id(20)]),
			{
				constraint: "post_status_moves",
			},
		);
	}),
);

test(
	"marketing topics and company-rule gate are available",
	transaction(async () => {
		await asPartner();
		await db.query(
			"insert into knowledge_revision (item_id, version, title, notes, gate_on) values ($1, 1, 'Example rule', 'Example note', array['marketing_post'])",
			[sourceItem],
		);
		const { rows } = await db.query<{ slug: string }>(
			"select slug from knowledge_topic where slug like 'marketing_%' order by slug collate \"C\"",
		);
		assert.deepEqual(
			rows.map(({ slug }) => slug),
			[
				"marketing_claims",
				"marketing_learning",
				"marketing_playbook",
				"marketing_visuals",
				"marketing_voice",
			],
		);
	}),
);

test(
	"ideas can only cite an approved knowledge item",
	transaction(async () => {
		await db.query(
			"insert into idea (id, angle, hook, pillar, is_exploration) values ($1, 'Example angle', 'Example hook', 'Example pillar', true)",
			[id(40)],
		);
		await db.query(
			"insert into idea_source (idea_id, item_id) values ($1, $2)",
			[id(40), sourceItem],
		);
		await assert.rejects(check(), { constraint: "idea_source_approved" });
	}),
);

test(
	"a template cannot retire before it was introduced",
	transaction(async () => {
		await assert.rejects(
			db.query(
				"insert into design_template (name, format, introduced_on, retired_on) values ('Example invalid', 'photo', '2027-01-01', '2026-12-31')",
			),
			{
				constraint: "design_template_retired_after_introduced",
			},
		);
	}),
);

test(
	"third same-format post needs a noted rotation override",
	transaction(async () => {
		for (const n of [20, 21]) {
			await addPost(n, { day: "2027-01-11T12:00:00Z" });
			await receipts(n, standard);
		}
		await check();
		await db.query("savepoint before_third");
		await addPost(22, { day: "2027-01-17T12:00:00Z" });
		await receipts(22, standard);
		await assert.rejects(check(), {
			constraint: "post_rotation",
			detail: "[2]",
		});
		await db.query("rollback to before_third");
		await assert.rejects(addPost(22, { reasons: ["rotation_override"] }), {
			constraint: "post_rotation_override_note",
		});
		await db.query("rollback to before_third");
		await addPost(22, {
			day: "2027-01-17T12:00:00Z",
			reasons: ["rotation_override"],
			note: "Example exception",
		});
		await check();
		const { rows } = await db.query(
			"select status, approval_mode from post where id = $1",
			[id(22)],
		);
		assert.deepEqual(rows, [
			{ status: "drafted", approval_mode: "explicit_required" },
		]);
	}),
);

async function addIdea(n: number, hook: string, spikeKey?: string) {
	await db.query(
		"insert into idea (id, angle, hook, pillar, is_exploration) values ($1, 'Example angle', $2, 'Example pillar', true)",
		[id(n), hook],
	);
	if (spikeKey)
		await db.query(
			"insert into idea_source (idea_id, spike_key) values ($1, $2)",
			[id(n), spikeKey],
		);
}

for (const [rule, rows] of [
	[1, [{ template }, { template, day: "2027-01-30T12:00:00Z" }]],
	[3, [{ format: "photo" }, { format: "photo", account: instagram }]],
	[
		4,
		[
			{ idea: id(40) },
			{ idea: id(40), account: facebook },
			{ idea: id(40), account: instagram, format: "photo" },
		],
	],
	[5, [{ idea: id(40) }, { idea: id(41) }]],
	[
		6,
		[
			{ idea: id(40) },
			{ idea: id(41), account: facebook },
			{ idea: id(42), account: instagram, format: "photo" },
		],
	],
] satisfies [number, DraftOptions[]][]) {
	test(
		`rotation rule ${rule} reports the conflict from stored posts`,
		transaction(async () => {
			await addIdea(
				40,
				"Example hook",
				rule === 6 ? "example-spike" : undefined,
			);
			await addIdea(41, "Example hook", "example-spike");
			await addIdea(42, "Another hook", "example-spike");
			for (const [index, options] of rows.entries()) {
				const post = 20 + index;
				await addPost(post, {
					day: "2027-01-11T12:00:00Z",
					reasons: ["rotation_override", "new_template"],
					note: "Example exception",
					...options,
				});
				if (rule === 3) await medium(post);
			}
			await check();
			const { rows: conflicts } = await db.query<{ rule_id: number }>(
				"select rule_id from post_rotation_conflicts($1) order by rule_id",
				[id(19 + rows.length)],
			);
			assert.deepEqual(
				conflicts.map(({ rule_id }) => rule_id),
				[rule],
			);
		}),
	);
}

test(
	"weekly rotation targets are seeded without blocking an individual post",
	transaction(async () => {
		const { rows } = await db.query<{ id: number }>(
			"select id from rotation_rule order by id",
		);
		assert.deepEqual(
			rows.map(({ id }) => id),
			[1, 2, 3, 4, 5, 6, 7, 8],
		);
		await addPost(20);
		await receipts(20, standard);
		await check();
	}),
);

test(
	"a source can support three posts across two weeks and no fourth post",
	transaction(async () => {
		for (const [index, day] of [
			"2027-01-11",
			"2027-01-12",
			"2027-01-18",
			"2027-01-25",
		].entries()) {
			const idea = 40 + index;
			const post = 20 + index;
			await addIdea(idea, `Example hook ${index}`, "example-spike");
			await addPost(post, { idea: id(idea), day: `${day}T12:00:00Z` });
			await receipts(post, standard);
			if (index < 3) await check();
		}
		await assert.rejects(check(), {
			constraint: "post_rotation",
			detail: "[6]",
		});
	}),
);

test("sync dates are unique per owner, including the global scope", async () => {
	const insert = (owner: string | null) =>
		db.query<{ id: string }>(
			`
			insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read, owner_party_id)
			values ('linkedin_chrome', '2027-01-07', now(), now(), 'ok', 0, $1)
			returning id
		`,
			[owner],
		);
	const sameDayOwners = [null, partner, otherPartner];
	const runs = await Promise.all(sameDayOwners.map(insert));
	assert.equal(
		new Set(runs.flatMap(({ rows }) => rows.map(({ id }) => id))).size,
		3,
	);
	for (const owner of sameDayOwners)
		await assert.rejects(insert(owner), { code: "23505" });
	await assert.rejects(insert(id(999)), { code: "23503" });
});
