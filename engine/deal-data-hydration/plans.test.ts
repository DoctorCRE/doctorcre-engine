import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	type Candidate,
	digest,
	targetIdentity,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import { applyReviewed, dryRun } from "../../scripts/deal-data-hydration.ts";
import {
	hydrationBuild,
	hydrationFixture,
	portfolioFixture,
	spaceFact,
} from "./reconcile.test.ts";

test("a planned tour needs every mapped stop and replays the ordered itinerary", async (t) => {
	const { db, fixture, deal, property, missing } = await hydrationFixture(t);
	const first = randomUUID();
	const seedProperty = (id: string) =>
		fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${id}', 'Example Property');
		insert into deal_property (deal_id,property_id) values ('${deal}','${id}'); commit`);
	await seedProperty(property);
	const tour = {
		kind: "tour",
		deal,
		id: first,
		source: { kind: "reviewed_itinerary", record: first, revision: "snapshot" },
		vacancy: "new itinerary",
		approved: "partner confirmed",
		plannedOn: "2031-05-18",
		start: "10:00",
		timeZone: "America/Chicago",
		notes: null,
		stops: [
			{ property, start: "10:00" },
			{ property: missing, start: "11:00" },
		],
	};
	const { runner: build } = await hydrationBuild(fixture, {
		deals: [deal],
		facts: [tour],
		sources: ["reviewed_itinerary"],
	});
	const blocked = await dryRun(db, build);
	assert.deepEqual(
		blocked.candidates.map(({ state }) => state),
		["unresolved", "unresolved", "unresolved"],
	);
	assert.deepEqual(await applyReviewed(db, build, blocked), []);
	await seedProperty(missing);
	const reviewed = await dryRun(db, build);
	assert.deepEqual(
		reviewed.candidates.map(({ state }) => state),
		["insert", "insert", "insert"],
	);
	assert.equal(
		(await applyReviewed(db, build, reviewed))[0]?.status,
		"committed",
	);
	assert.deepEqual(
		(
			await fixture.db.query(
				"select property_id, position from tour_stop order by position",
			)
		).rows,
		[
			{ property_id: property, position: 1 },
			{ property_id: missing, position: 2 },
		],
	);
	assert.equal(
		(await applyReviewed(db, build, reviewed))[0]?.status,
		"already_committed",
	);
});

test("all hydration refusals preserve their reasons and give only unresolved decisions an issue kind", async (t) => {
	const { db, fixture, open, parked, owner, action, build, startWorkflow } =
		await portfolioFixture(t);
	const { workflow } = await startWorkflow();
	const document = randomUUID();
	const installment = randomUUID();
	const mail = randomUUID();
	const saved = spaceFact(open);
	const partner = spaceFact(open, "sample-partner-row");
	const emailDay = "2031-05-04";
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('lease', 'Lease');
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes, version)
			values ('${document}', '${parked}', 'lease', 'Sample prior lease', 'deal_documents', 'sample/other-chain',
				'application/pdf', '${digest("sample prior lease")}', 18, 1);
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '${emailDay}T12:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${mail}', '<sample-2147@example.test>', 'sample@example.test', 'Sample review', 'Sample contribution');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${open}');
		insert into invoice_email (evidence_ref, sender, deal_name, occurred_at, email_date) values
			('sample-invoice-capture', 'sample@example.test', 'Sample Deal A', '${emailDay}T12:00:00Z', '${emailDay}');
		insert into commission (deal_id, expected) values ('${open}', 400);
		insert into commission_payment (id, deal_id, amount) values ('${installment}', '${open}', 400);
		insert into space_need (id, deal_id, name) values ('${saved.id}', '${open}', 'Sample stored requirement');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into space_need (id, deal_id, name) values ('${partner.id}', '${open}', 'Sample partner requirement');
		commit`);
	const base = {
		deal: open,
		vacancy: "sample independent evidence",
		source: {
			kind: "old_system",
			record: "sample-item",
			revision: "sample_revision",
		},
	};
	const plan = { ...base, workflow, version: 1, todo: "requirements" };
	const file = {
		...base,
		kind: "file",
		id: randomUUID(),
		fileKind: "lease",
		name: "Sample lease file",
		key: "sample/lease",
		contentType: "application/pdf",
		sha256: digest("sample lease"),
		bytes: 12,
		version: 1,
		supersedes: null,
		note: null,
	};
	const version = {
		...base,
		kind: "lease_version",
		id: randomUUID(),
		lease: randomUUID(),
		version: 1,
		file: document,
		executedOn: "2031-05-01",
		commencementOn: "2031-06-01",
		expirationOn: "2032-06-01",
		executionProof: "sample signature",
		terms: {},
	};
	const option = {
		...base,
		kind: "lease_option",
		leaseVersion: version.id,
		number: 1,
		optionKind: "renewal",
		noticeOn: "2032-05-01",
		terms: "Sample renewal",
	};
	const date = {
		...base,
		kind: "critical_date",
		id: randomUUID(),
		dateKind: "other",
		dueOn: "2031-05-02",
		label: "Sample date",
		offer: null,
		leaseVersion: null,
		option: null,
		file: null,
		note: null,
	};
	const payment = {
		...base,
		kind: "payment",
		id: randomUUID(),
		installment: "sample-first",
		amount: 400,
		invoicedOn: null,
		dueOn: null,
		receivedOn: null,
	};
	const capture = {
		...base,
		kind: "invoice_evidence",
		ref: "sample-invoice-capture",
		payment: installment,
		emailDay,
	};
	const mailAction = {
		...base,
		kind: "mail_action",
		email: mail,
		mailbox: owner,
	};
	const tour = {
		...base,
		kind: "tour",
		id: randomUUID(),
		approved: "sample itinerary",
		plannedOn: "2031-05-06",
		start: null,
		timeZone: null,
		notes: null,
		stops: [],
	};
	const cases = [
		[
			"vacancy has no independent evidence",
			"unverified_source",
			{ ...spaceFact(open), vacancy: null },
		],
		["existing target differs", "contradictory_fact", saved],
		["existing target differs", null, partner],
		[
			"workflow revision is not current and applicable",
			"missing_prerequisite",
			{ ...plan, kind: "plan_target", version: 2, target: "2031-05-07" },
		],
		[
			"workflow revision is not current and applicable",
			"missing_prerequisite",
			{ ...plan, kind: "workflow_confirmation", version: 2 },
		],
		[
			"workflow suggestion requires Wave 0 reconciliation",
			"missing_prerequisite",
			{ ...plan, kind: "workflow_settlement", proposal: randomUUID() },
		],
		[
			"completion requires the authenticated partner save",
			"needs_partner_save",
			{ ...plan, kind: "workflow_confirmation" },
		],
		[
			"file version and predecessor disagree",
			"contradictory_fact",
			{ ...file, version: 2 },
		],
		[
			"document predecessor belongs to another file chain",
			"contradictory_fact",
			{ ...file, version: 2, supersedes: document },
		],
		[
			"file bytes, size or content type could not be verified",
			"unverified_source",
			file,
		],
		[
			"lease has no executed first version",
			"missing_prerequisite",
			{
				...base,
				kind: "lease",
				id: randomUUID(),
				tenant: randomUUID(),
				property: randomUUID(),
			},
		],
		[
			"lease signature or dates are unresolved",
			"unverified_source",
			{ ...version, executionProof: null },
		],
		[
			"lease and signed document require the same deal",
			"contradictory_fact",
			version,
		],
		[
			"suite has no exact signed lease and property",
			"missing_identity",
			{
				...base,
				kind: "lease_suite",
				lease: version.lease,
				leaseVersion: version.id,
				property: randomUUID(),
				suite: randomUUID(),
			},
		],
		[
			"signed option has no unambiguous notice day",
			"unverified_source",
			{ ...option, noticeOn: null },
		],
		[
			"option needs an exact version and notice no later than expiry",
			"contradictory_fact",
			option,
		],
		[
			"date has incompatible evidence anchors",
			"contradictory_fact",
			{ ...date, offer: randomUUID(), file: document },
		],
		[
			"offer is not open on this deal",
			"contradictory_fact",
			{ ...date, offer: randomUUID() },
		],
		[
			"document is outside this deal",
			"contradictory_fact",
			{ ...date, file: document },
		],
		[
			"no exact commission amount",
			"unverified_source",
			{ ...base, kind: "commission", expected: null, gross: null },
		],
		[
			"gross commission needs the closing partner's existing ladder",
			"missing_prerequisite",
			{ ...base, kind: "commission", expected: null, gross: 400 },
		],
		[
			"installment identity is ambiguous",
			"ambiguous_match",
			{ ...payment, installment: null },
		],
		[
			"cohort-changing invoice day requires the existing partner invoice action",
			"needs_partner_save",
			{ ...payment, invoicedOn: emailDay },
		],
		[
			"payment requires an exact separately recorded invoice and receipt",
			"needs_partner_save",
			{ ...payment, receivedOn: emailDay },
		],
		[
			"invoice evidence needs an exact same-deal installment",
			"missing_identity",
			{ ...capture, payment: randomUUID() },
		],
		[
			"invoice evidence requires the existing mailbox capture",
			"missing_prerequisite",
			{ ...capture, ref: "sample-uncaptured-invoice" },
		],
		[
			"captured invoice does not identify this payment and day",
			"contradictory_fact",
			{ ...capture, emailDay: "2031-05-05" },
		],
		[
			"captured invoice awaits the existing partner invoice action",
			"needs_partner_save",
			capture,
		],
		[
			"premises has no exact existing property survivor for this deal",
			"missing_identity",
			{
				...base,
				kind: "property_link",
				legacyDeal: open,
				premises: randomUUID(),
				space: randomUUID(),
				buildings: [{ id: randomUUID(), merged_into: null }],
			},
		],
		[
			"participant or role is unresolved",
			"missing_identity",
			{ ...base, kind: "participant", oldParty: randomUUID(), role: "client" },
		],
		[
			"relationship lacks exact reviewed endpoints",
			"missing_identity",
			{
				...base,
				kind: "relationship",
				id: randomUUID(),
				relationship: "knows",
				oldParty: owner,
				oldOtherParty: randomUUID(),
				participantRole: "client",
				approved: "sample relationship review",
				startedOn: null,
				endedOn: null,
				note: null,
			},
		],
		[
			"use the authenticated partner action save",
			"needs_partner_save",
			mailAction,
		],
		[
			"no accessible filed contribution",
			"unverified_source",
			{ ...mailAction, mailbox: randomUUID() },
		],
		[
			"source does not prove an open ordinary action and its own day",
			"unverified_source",
			{ ...action(open), dueOn: null },
		],
		[
			"missing or conflicting deal or partner identity",
			"missing_identity",
			{ ...action(open), legacyDeal: parked },
		],
		[
			"space need requires exactly one applicable deal",
			"ambiguous_match",
			{ ...spaceFact(open), mappedDeal: parked },
		],
		[
			"vendor requirement has no mapped vendor",
			"missing_identity",
			{
				...spaceFact(open),
				vendor: {
					id: randomUUID(),
					reviewedDeal: open,
					ref: "sample-vendor",
					revision: "sample-rev",
					applicability: "sample requirement",
				},
			},
		],
		[
			"a tour requires a reviewed, nonempty itinerary",
			"unverified_source",
			tour,
		],
		[
			"itinerary time lacks an exact Central time",
			"unverified_source",
			{
				...tour,
				timeZone: "America/New_York",
				stops: [{ property: randomUUID(), start: "09:00" }],
			},
		],
	] as const;
	type Observed = { state: string; reason: string; issue: unknown };
	const observations: Observed[] = [];
	const expected: Observed[] = [];
	const record = (
		decision:
			| Awaited<ReturnType<typeof dryRun>>["candidates"][number]
			| undefined,
		reason: string,
		issue: string | null,
	) => {
		assert.ok(decision, reason);
		observations.push({
			state: decision.state,
			reason: decision.reason,
			issue: Reflect.get(decision, "issue"),
		});
		expected.push({
			state: issue === null ? "protected" : "unresolved",
			reason,
			issue,
		});
	};
	for (const [reason, issue, fact] of cases) {
		const { runner } = await build([fact]);
		const report = await dryRun(db, runner);
		record(
			report.candidates.find(
				({ source }) => source.record === fact.source.record,
			),
			reason,
			issue,
		);
	}
	const { runner } = await build([
		spaceFact(open, "candidate-a"),
		spaceFact(open, "candidate-b"),
	]);
	const prerequisite = {
		table: "space_need",
		key: { id: randomUUID() },
	} as const;
	const transitive = (candidates: Candidate[]) => {
		const [first, second] = candidates;
		assert.ok(first && second);
		return { first, second };
	};
	const dependencyCases = [
		[
			"competing candidate identity or business slot",
			"ambiguous_match",
			({ first, second }: ReturnType<typeof transitive>) => [
				first,
				{ ...second, key: first.key },
			],
		],
		[
			"separate row occupies this slot",
			"ambiguous_match",
			({ first }: ReturnType<typeof transitive>) => [
				{ ...first, slots: [{ id: saved.id }] },
			],
		],
		[
			`missing prerequisite ${targetIdentity(prerequisite)}`,
			"missing_prerequisite",
			({ first }: ReturnType<typeof transitive>) => [
				{ ...first, dependencies: [prerequisite] },
			],
		],
		[
			"cyclic or blocked dependency",
			"missing_prerequisite",
			({ first, second }: ReturnType<typeof transitive>) => [
				{ ...first, dependencies: [{ table: second.table, key: second.key }] },
				{ ...second, dependencies: [{ table: first.table, key: first.key }] },
			],
		],
	] as const;
	for (const [reason, issue, prepare] of dependencyCases) {
		const report = await dryRun(db, {
			...runner,
			prepare: async (tx, facts) =>
				prepare(transitive(await runner.prepare(tx, facts))),
		});
		assert.ok(report.candidates.length > 0, reason);
		for (const decision of report.candidates) record(decision, reason, issue);
	}
	assert.deepEqual(observations, expected);
});
