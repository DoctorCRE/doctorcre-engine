import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { docWorkClaimPayload } from "../shared/doc-work.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docWorkPauseOffers } from "./doc-preference-learning.ts";
import { claimDocWork, queueDocWorkForEvent } from "./doc-work.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

test("claims carry the latest private examples and a third recent Not needed rejection offers a pause", async (t) => {
	const { db, setup, cleanup, writerUrl, save } = doorTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const other = randomUUID();
	const next = randomUUID();
	const kind = "deal_quiet";
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner A'), ('${other}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${next}', 'next-work', '${kind}', '${owner}', 'deal', '${owner}', 'example-version');
	`);
	async function reject(
		user: string,
		jobKind: string,
		days: number,
		reason = "not_needed",
	) {
		const id = randomUUID();
		await db.query(
			`
			with e as (
				insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values ($1, $2, $3, 'deal', $3, 'example-version') returning id
			), w as (
				insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents,
					title, why_now, finished_at, decided_at, decided_by_user_id, reject_reason)
				select $1::uuid, e.id, $3, 'rejected', 60, 0, 'Review work', 'Example reason',
					now() - make_interval(days => $4), now() - make_interval(days => $4), $3, $5 from e
				returning id
			)
			insert into doc_preference_signal (user_id, signal, source_action_id, job_kind, observed_at)
			select $3, 'rejected_work', 'rejected_work/' || w.id, $2, now() - make_interval(days => $4) from w
		`,
			[id, jobKind, user, days, reason],
		);
		return `rejected_work/${id}`;
	}
	const first = await reject(owner, kind, 14);
	const second = await reject(owner, kind, 21);
	await reject(owner, kind, 31);
	await reject(owner, "date_ahead", 1);
	await reject(owner, kind, 1, "already_handled");
	await reject(other, kind, 1);
	const offers = (user: string) =>
		nextTransaction(writerUrl, "job", async (tx) => {
			await stampNextSave(tx, { user });
			return docWorkPauseOffers(tx);
		});
	assert.deepEqual(await offers("partner_a"), { offers: [] });
	const third = await reject(owner, kind, 2);
	assert.deepEqual(
		await save({ user: "partner_a" }, "doc/work/pause-offers", {}, "GET"),
		[200, { offers: [{ job_kind: kind }] }],
	);
	assert.deepEqual(await offers("partner_b"), { offers: [] });

	const draft = randomUUID();
	const step = randomUUID();
	const proposal = randomUUID();
	const daily = randomUUID();
	const sources = [
		["drop_reply", `drop_reply/${draft}/1`],
		["drop_reply_too_short", `drop_reply/${draft}/2`],
		["drop_step", `drop_step/${step}/3`],
		["drop_proposal", `drop_proposal/${proposal}`],
		["drop_mark", "drop_mark/4"],
		["daily_skip", `daily_skip/${daily}`],
		["undo_mail_link", "undo_mail_link/5"],
	];
	for (const [index, [signal, source]] of sources.entries()) {
		await db.query(
			`insert into doc_preference_signal (user_id, signal, source_action_id, observed_at)
			values ($1, $2, $3, now() - make_interval(hours => $4)), ($5, $2, $3, now())`,
			[owner, signal, source, index + 1, other],
		);
	}
	const ownEdit = `edited_before_approve/${randomUUID()}`;
	await db.query(
		`insert into doc_preference_signal (user_id, signal, source_action_id, job_kind)
		values ($1, 'edited_before_approve', $2, $3),
			($1, 'edited_before_approve', 'edited_before_approve/' || gen_random_uuid(), 'call_finished'),
			($4, 'edited_before_approve', 'edited_before_approve/' || gen_random_uuid(), $3)`,
		[owner, ownEdit, kind, other],
	);
	await nextTransaction(writerUrl, "save", (tx) =>
		queueDocWorkForEvent(tx, { id: next }),
	);
	const claim = docWorkClaimPayload.parse(
		await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			claimDocWork(tx, owner, "mac"),
		),
	);
	assert.equal(claim.event.event_id, next);
	assert.equal(claim.signals.length, 10);
	assert.deepEqual(
		claim.signals.slice(0, 8).map((s) => s.source_action_id),
		[ownEdit, ...sources.map(([, source]) => source)],
	);
	assert.ok(claim.signals.some((s) => s.reject_reason === "already_handled"));
	assert.ok(
		claim.signals.some(
			(s) => s.source_action_id === third && s.reject_reason === "not_needed",
		),
	);
	assert.ok(
		!claim.signals.some((s) => [first, second].includes(s.source_action_id)),
	);
});
