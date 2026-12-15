import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { weeklyFixture as f, opportunityDatabase } from "./fixture.ts";
import {
	centralWeek,
	evidenceTiming,
	practiceEvidence,
	rankPractices,
} from "./timing.ts";
import { readOpportunityReminders } from "./week.ts";

test("uses the Central week and distinguishes a stated window from an unsupported exact day", () => {
	assert.equal(centralWeek("2026-12-14T05:59:00Z"), "2026-12-07");
	assert.equal(centralWeek("2026-12-14T06:00:00Z"), "2026-12-14");
	const today = "2026-12-15";
	const record = {
		id: "one",
		label: "Filed call",
		href: "/leads",
		on: "2026-11-20",
		observed_at: "2026-11-20T15:00Z",
	};
	const conversation = practiceEvidence({
		...record,
		kind: "conversation",
		text: "Talk again in March. Our lease ends next fall.",
	});
	const confirmed = evidenceTiming([conversation], today);
	assert.equal(confirmed.band, "confirmed");
	assert.deepEqual(confirmed.window, {
		from: "2027-09-01",
		through: "2027-11-30",
		label: "fall 2027",
	});
	const permit = {
		...record,
		kind: "nearby",
		text: "A permit was issued.",
	} as const;
	const unknown = evidenceTiming([permit], today);
	assert.equal(unknown.band, "unknown");
	const rows = [
		{ id: "available", timing: unknown, changes: [], contact: "reachable" },
		{ id: "held", timing: confirmed, changes: [], contact: "do_not_contact" },
	];
	assert.deepEqual(
		rankPractices(rows, today).map(({ id }) => id),
		["held", "available"],
	);
});

test("does not confirm a lease window from a question or unconfirmed estimate", () => {
	for (const text of [
		"Unconfirmed estimate. Verify whether the lease ends next fall.",
		"Does their lease end next fall? Do we know when the lease ends next fall?",
		"They think their lease ends next fall.",
	]) {
		const evidence = practiceEvidence({
			id: "call",
			kind: "conversation",
			text,
			label: "Filed call",
			href: "/leads",
			on: "2026-11-20",
			observed_at: "2026-11-20T15:00Z",
		});
		assert.equal(
			evidenceTiming([evidence], "2026-12-15").band,
			"unknown",
			text,
		);
	}
});

for (const [text, band] of [
	["Tentative: our lease ends next fall.", "unknown"],
	["Our lease ends next fall, pending confirmation.", "unknown"],
	["We doubt the lease ends next fall.", "unknown"],
	["They denied the lease ends next fall.", "unknown"],
	["No evidence the lease ends next fall.", "unknown"],
	["Unlikely the lease ends next fall.", "unknown"],
	["Rumor that their lease ends next fall.", "unknown"],
	["Our lease ends next fall, but that is unlikely.", "unknown"],
	["Our lease ends next fall, according to speculation.", "unknown"],
	["The current lease ends on May 15?", "unknown"],
	["Owner confirmed the lease expires 2028-02-26.", "confirmed"],
	[
		"Dr. Example stated that the current lease expires 2028-05-01.",
		"confirmed",
	],
	["Our lease ends next fall. Unconfirmed rent.", "confirmed"],
] as const) {
	test(`classifies timing in its own sentence: ${text}`, () => {
		const fact = practiceEvidence({
			id: "call",
			kind: "conversation",
			label: "Filed call",
			href: "/leads",
			on: "2026-11-20",
			observed_at: "2026-11-20T15:00Z",
			text,
		});
		assert.equal(evidenceTiming([fact], "2026-12-15").band, band);
	});
}

test("a withdrawal ends early resurfacing without removing the practice signal", async (t) => {
	const db = await opportunityDatabase(t);
	const reminders = () =>
		nextPartnerRead(db.connectionString, "avery", (tx) =>
			readOpportunityReminders(tx, f.avery, f.at),
		);
	assert.ok((await reminders())[0]?.early);
	await db.db.query(
		"update territory_radar_item set stage = 'withdrawn' where id = $1",
		[f.radar],
	);
	assert.deepEqual(await reminders(), []);
});
