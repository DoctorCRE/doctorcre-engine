import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, useFixturePartners } from "../test-copy.ts";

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

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner One'),
			('${otherPartner}', 'person', 'Example Partner Two');
		insert into app_user (id, slug) values ('${partner}', 'partner_a'), ('${otherPartner}', 'partner_b');
		insert into social_account (id, owner_party_id, platform, handle) values
			('${linkedin}', '${partner}', 'linkedin', 'example-one'),
			('${facebook}', '${partner}', 'facebook', 'example-two'),
			('${instagram}', '${partner}', 'instagram', 'example-three');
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
	"an explicit draft cannot be published directly or scheduled without approval",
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
		await assert.rejects(check(), {
			constraint: "post_approved_before_scheduled",
		});
	}),
);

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
	"editing an approved scheduled post requires moving to drafted or approving its new text",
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
		await db.query("savepoint before_edit");
		await db.query(edit, [id(20)]);
		await assert.rejects(check(), {
			constraint: "post_approved_before_scheduled",
		});
		await db.query("rollback to before_edit");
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
