import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import {
	weeklyFixture as f,
	opportunityDatabase,
	seedOpportunityOutcomes,
} from "./fixture.ts";
import { readOpportunityOutcomes } from "./outcomes.ts";

test("reconciles signed agreements, dated receipts, conflicting origins and delivered trial denominators", async (t) => {
	const db = await opportunityDatabase(t);
	await seedOpportunityOutcomes(db);
	await nextPartnerRead(db.connectionString, "blake", async (tx) => {
		const report = await readOpportunityOutcomes(
			tx,
			"2026-01-01",
			"2026-12-15",
		);
		assert.deepEqual(report.counts, {
			response: 6,
			qualified: 4,
			signed: 2,
			won: 2,
			lost: 1,
			collected: 1,
		});
		assert.equal(report.received_cents, 1_840_000);
		const receipt = report.items.find(({ kind }) => kind === "collected");
		assert.deepEqual(
			receipt?.origins.map(({ introducer, channel, offer, timing }) => ({
				introducer,
				channel,
				offer,
				timing,
			})),
			[
				{
					introducer: "Sound Bank",
					channel: "email",
					offer: "Lease timeline audit",
					timing: "confirmed",
				},
			],
		);
		assert.deepEqual(
			report.items.find(({ id, kind }) => id === f.pineDeal && kind === "won")
				?.origins,
			[],
		);
		assert.equal(
			report.items.find(
				({ id, kind }) => id === f.seasideDeal && kind === "lost",
			)?.origins.length,
			2,
		);
		assert.deepEqual(report.trial, {
			deliverable: { delivered: 2, replies: 2 },
			consultation: { delivered: 2, replies: 1 },
			unknown_replies: 3,
		});
		const later = await readOpportunityOutcomes(tx, "2027-01-01", "2027-01-31");
		assert.equal(later.received_cents, 660_000);
	});
});
