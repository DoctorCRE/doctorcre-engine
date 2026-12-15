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

test("separate responding enrollments for the same party leave a deal's origin disputed", async (t) => {
	const db = await opportunityDatabase(t);
	await seedOpportunityOutcomes(db);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into deal_party (deal_id, party_id, role) values ('${f.pineDeal}', '${f.harbor}', 'lead');
		insert into lead_sequence (id, slug, name, play_category)
		values ('00000000-0000-4000-8000-000000000200', 'fixture-second', 'Second outreach', 'expansion');
		insert into lead_sequence_enrollment (id, sequence_id, party_id, owner_user_id, recipient_email, status, stopped_at, batch_id)
		select '00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000200',
			party_id, owner_user_id, recipient_email, 'stopped_reply', '2026-05-30T17:00Z', batch_id
		from lead_sequence_enrollment where id = '00000000-0000-4000-8000-000000000102';
		insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, status, sent_at, sent_item_id, body_sha256)
		values ('00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000201', 1,
			'${f.avery}', 'example-102@example.test', 'Consultation', 'Example delivery',
			'2026-05-28T17:00Z', 'sent', '2026-05-28T17:00Z', 'delivery-202', repeat('d',64));
		insert into lead_opportunity_review (activity_id, review_kind, party_id, reviewer_id, evidence_on, arm, timing)
		values ('00000000-0000-4000-8000-000000000202', 'trial', '${f.harbor}', '${f.avery}', '2026-05-28', 'Consultation', 'unknown');
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const report = await readOpportunityOutcomes(
			tx,
			"2026-01-01",
			"2026-12-15",
		);
		const won = report.items.find(
			({ id, kind }) => id === f.pineDeal && kind === "won",
		);
		assert.deepEqual(
			won?.origins.map(({ offer }) => offer),
			["Startup budget", "Consultation"],
		);
	});
});
