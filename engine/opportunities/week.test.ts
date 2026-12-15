import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { weeklyFixture as f, opportunityDatabase } from "./fixture.ts";
import {
	readOpportunityCoverage,
	readOpportunityProfile,
	readOpportunityReminders,
	readOpportunityWeek,
} from "./week.ts";

test("ranks dated practice evidence before contact status and keeps nearby evidence separate", async (t) => {
	const db = await opportunityDatabase(t);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const week = await readOpportunityWeek(tx, f.avery, f.week, f.at);
		assert.deepEqual(
			week.practices
				.slice(0, 4)
				.map(({ id, timing, contact }) => [id, timing.band, contact]),
			[
				[f.harbor, "confirmed", "reachable"],
				[f.bayou, "possible", "do_not_contact"],
				[f.coastal, "unknown", "research"],
				[f.emerald, "unknown", "research"],
			],
		);
		const profile = await readOpportunityProfile(
			tx,
			f.avery,
			f.harbor,
			f.week,
			f.at,
		);
		assert.equal(profile?.timing.window?.label, "fall 2027");
		assert.ok(profile?.timing.evidence.some(({ kind }) => kind === "estimate"));
		assert.equal(
			profile?.timing.evidence.find((item) => item.kind === "nearby")?.href,
			"https://public.example.test/permit",
		);
		assert.equal(profile?.warm_paths[0]?.state, "unconfirmed");
		const gap = await readOpportunityProfile(
			tx,
			f.avery,
			f.coastal,
			f.week,
			f.at,
		);
		assert.deepEqual(gap?.referral_gaps, [
			"No recorded lender path for this space decision",
		]);
		assert.doesNotMatch(JSON.stringify(week), /Private spring wording/);
		const coverage = await readOpportunityCoverage(
			tx,
			f.avery,
			f.at,
			"Santa Rosa",
			"Dental",
		);
		assert.deepEqual(
			coverage.known.map(({ id }) => id),
			[f.harbor, f.coastal],
		);
		assert.deepEqual(
			coverage.upcoming.map(({ id }) => id),
			[f.harbor],
		);
		assert.deepEqual(
			coverage.gaps.map(({ practice }) => practice.id),
			[f.coastal],
		);
	});
});

test("uses the first observation and existing snooze, then returns one held reminder on its due date", async (t) => {
	const db = await opportunityDatabase(t);
	const reminders = (slug: string, id: string, at: string) =>
		nextPartnerRead(db.connectionString, slug, (tx) =>
			readOpportunityReminders(tx, id, at),
		);
	const [early] = await reminders("avery", f.avery, f.at);
	assert.equal(
		early?.early?.label,
		"Surfaced early: Navarre location added Dec 9",
	);
	assert.equal(early?.due_on, "2027-03-01");
	assert.deepEqual(await reminders("blake", f.blake, f.at), []);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${f.avery}', '${f.proposal}', 'snoozed', '2026-12-21T15:00Z')
	`);
	assert.deepEqual(await reminders("avery", f.avery, f.at), []);
	assert.deepEqual(await reminders("avery", f.avery, "2026-12-21T15:00Z"), [
		early,
	]);
	const held = await reminders("blake", f.blake, "2027-01-11T15:00Z");
	assert.equal(held.length, 1);
	assert.equal(held[0]?.research_only, true);
	assert.equal(held[0]?.early, null);
});

test("shared weekly marks retain the reviewing partner while other partners hold their own reminders", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into weekly_review (party_id, week_of) values ('${f.bayou}', '${f.week}');
	`);
	for (const [slug, viewer] of [
		["avery", f.avery],
		["blake", f.blake],
	] as const) {
		await nextPartnerRead(db.connectionString, slug, async (tx) => {
			const week = await readOpportunityWeek(tx, viewer, f.week, f.at);
			const mark = week.practices.find(({ id }) => id === f.bayou)?.review;
			assert.equal(mark?.reviewer, "avery");
			assert.equal(mark?.own, slug === "avery");
			assert.equal(
				week.follow_ups.some(({ party_id }) => party_id === f.harbor),
				slug === "avery",
			);
		});
	}
	await db.db.query("delete from weekly_review where party_id = $1", [f.bayou]);
	await nextPartnerRead(db.connectionString, "blake", async (tx) => {
		const week = await readOpportunityWeek(tx, f.blake, f.week, f.at);
		assert.equal(
			week.practices.find(({ id }) => id === f.bayou)?.review?.reviewer,
			null,
		);
	});
});
