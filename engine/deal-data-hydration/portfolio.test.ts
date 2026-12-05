import assert from "node:assert/strict";
import { test } from "node:test";

// Resolve the new module inside each case so the pinned base collects all six tests.
async function portfolioExport(
	name: string,
): Promise<(input: unknown) => unknown> {
	const url = new URL(
		"../../scripts/deal-data-hydration/portfolio.ts",
		import.meta.url,
	);
	const exports: Record<string, unknown> = await import(url.href);
	const candidate = exports[name];
	assert.ok(typeof candidate === "function", `${name} must be exported`);
	return (input) => candidate(structuredClone(input));
}

// Wave 3 replay inputs from the approved drawing for #2147.
const cedar = "00000000-0000-4000-8000-0000000000c1";
const birch = "00000000-0000-4000-8000-0000000000b1";
const aspen = "00000000-0000-4000-8000-0000000000a1";
const willow = "00000000-0000-4000-8000-0000000000e1";
const outside = "00000000-0000-4000-8000-0000000000f9";
const cedarActionId = "00000000-0000-4000-8000-00000000c011";
const cedarActionKey =
	'["next_step",[["id","00000000-0000-4000-8000-00000000c011"]]]';
const willowLeaseId = "00000000-0000-4000-8000-00000000e020";
const willowDocumentId = "00000000-0000-4000-8000-00000000e011";
const leaseWorkflow = "00000000-0000-4000-8000-000000000071";
const renewalWorkflow = "00000000-0000-4000-8000-000000000072";
const pinnedRules = {
	workflows: [
		{ workflow: leaseWorkflow, version: 3 },
		{ workflow: renewalWorkflow, version: 2 },
	],
	link: "1".repeat(64),
	parse: "2".repeat(64),
};
const publishedRules = {
	...pinnedRules,
	workflows: [
		{ workflow: leaseWorkflow, version: 4 },
		{ workflow: renewalWorkflow, version: 2 },
	],
};
const scope = {
	[cedar]: {
		cohort: "open",
		parked: false,
		phase: "touring",
		client: "00000000-0000-4000-8000-000000000c0c",
		account: null,
	},
	[birch]: {
		cohort: "open",
		parked: true,
		phase: "proposal",
		client: "00000000-0000-4000-8000-000000000b0c",
		account: "00000000-0000-4000-8000-000000000b0a",
	},
	[aspen]: {
		cohort: "closed_won",
		parked: false,
		phase: "closed",
		client: "00000000-0000-4000-8000-000000000a0c",
		account: null,
	},
	[willow]: {
		cohort: "lost",
		parked: false,
		phase: "dead",
		client: "00000000-0000-4000-8000-000000000e0c",
		account: null,
	},
};
const unavailable = [
	{
		deal: birch,
		source: "calendar",
		reason: "unsupported",
		locator: "calendar/example-birch-2021",
	},
	{
		deal: aspen,
		source: "document_store",
		reason: "unreadable",
		locator: "documents/example-aspen-scan-7",
	},
	{
		deal: willow,
		source: "mail",
		reason: "out_of_retention",
		locator: "mail/example-willow-2019",
	},
];

type Row = Record<string, unknown>;

function proposal(
	deal: string,
	table: string,
	record: string,
	key: Row,
	after: Row,
	kind = "old_system",
) {
	return {
		id: `urn:doctorcre:deal-hydration:v1/${table}/${kind}/${record}`,
		deal,
		table,
		key,
		dependencies: [],
		source: { kind, record, revision: "export-2026-12-01" },
		state: "insert",
		issue: null,
		reason: "reviewed missing fact",
		before: null,
		after,
		lastAudit: "0",
	};
}

const cedarAction = {
	...proposal(
		cedar,
		"next_step",
		"action-cedar-1",
		{ id: cedarActionId },
		{
			id: cedarActionId,
			deal_id: cedar,
			item_title: null,
			call_activity_id: null,
			what: "Confirm the Example Cedar Dental layout",
			due_on: "2026-12-10",
		},
	),
	slots: [{ deal_id: cedar, item_title: null, call_activity_id: null }],
};
const planSlot = { deal_id: cedar, todo: "market_survey" };
const clearedTarget = {
	...proposal(cedar, "deal_plan_date", "target-cedar-1", planSlot, {
		...planSlot,
		target_on: "2026-12-15",
	}),
	state: "protected",
	reason: "partner cleared the plan target",
	before: { ...planSlot, target_on: null },
	lastAudit: "318",
};

function document(
	deal: string,
	id: string,
	record: string,
	r2_key: string,
	kind: string,
	sha256: string,
	name: string,
) {
	const object = { r2_bucket: "deal_documents", r2_key };
	return {
		...proposal(
			deal,
			"document",
			record,
			{ id },
			{
				id,
				deal_id: deal,
				...object,
				kind,
				sha256,
				name,
			},
			"document_store",
		),
		slots: [object, { deal_id: deal, r2_bucket: "deal_documents", sha256 }],
	};
}

const birchPlan = document(
	birch,
	"00000000-0000-4000-8000-00000000b011",
	"file-birch-1",
	"example/birch-floor-plan",
	"floor_plan",
	"b".repeat(64),
	"Example Birch floor plan.pdf",
);
const installmentId = "00000000-0000-4000-8000-00000000a021";
const installment = {
	...proposal(
		aspen,
		"commission_payment",
		"payment-aspen-2",
		{ id: installmentId },
		{
			id: installmentId,
			deal_id: aspen,
			amount: 12500,
			invoiced_on: "2025-03-02",
			due_on: null,
			received_on: null,
		},
	),
	dependencies: [{ table: "commission", key: { deal_id: aspen } }],
	state: "unresolved",
	issue: "needs_partner_save",
	reason:
		"cohort-changing invoice day requires the existing partner invoice action",
};
const ambiguousDocument = {
	state: "unresolved",
	issue: "ambiguous_match",
	reason: "competing candidate identity or business slot",
};
const aspenLease = {
	...document(
		aspen,
		"00000000-0000-4000-8000-00000000a011",
		"file-aspen-1",
		"example/aspen-lease-1",
		"lease",
		"c".repeat(64),
		"Example Aspen signed lease.pdf",
	),
	...ambiguousDocument,
};
const aspenCopy = {
	...document(
		aspen,
		"00000000-0000-4000-8000-00000000a012",
		"file-aspen-2",
		"example/aspen-lease-2",
		"lease",
		"c".repeat(64),
		"Example Aspen signed lease copy.pdf",
	),
	...ambiguousDocument,
};
const leaseVersionId = "00000000-0000-4000-8000-00000000e021";
const willowVersion = {
	...proposal(
		willow,
		"lease_version",
		"lease-willow-1",
		{ id: leaseVersionId },
		{
			id: leaseVersionId,
			lease_id: willowLeaseId,
			version: 1,
			document_id: willowDocumentId,
			executed_on: "2019-04-01",
			commencement_on: "2019-06-01",
			expiration_on: "2029-05-31",
		},
	),
	slots: [{ lease_id: willowLeaseId, version: 1 }],
	dependencies: [
		{ table: "lease", key: { id: willowLeaseId } },
		{ table: "document", key: { id: willowDocumentId } },
	],
	state: "unresolved",
	issue: "contradictory_fact",
	reason: "lease and signed document require the same deal",
};
const willowDate = {
	id: "00000000-0000-4000-8000-00000000e031",
	deal_id: willow,
	kind: "lease_end",
	offer_id: null,
	lease_version_id: null,
	option_number: null,
	due_on: "2029-05-31",
	source: "Example signed lease",
	document_id: null,
	note: null,
	status: "proposed",
};

function saved<T extends { after: Row }>(decision: T, lastAudit: string) {
	return {
		...decision,
		state: "already_present",
		reason: "exact saved values",
		before: { ...decision.after },
		lastAudit,
	};
}

const savedDate = saved(
	proposal(
		willow,
		"critical_date",
		"date-willow-1",
		{ id: willowDate.id },
		willowDate,
	),
	"402",
);
const outsideActionId = "00000000-0000-4000-8000-00000000f911";
const outsideAction = {
	...proposal(
		outside,
		"next_step",
		"action-outside-1",
		{ id: outsideActionId },
		{
			id: outsideActionId,
			deal_id: outside,
			what: "Call the Example Outside Clinic",
			due_on: "2026-12-11",
		},
	),
	state: "out_of_scope",
	reason: "deal is not in the portfolio",
};
const decisions = [
	cedarAction,
	clearedTarget,
	birchPlan,
	installment,
	aspenLease,
	aspenCopy,
	willowVersion,
	savedDate,
	outsideAction,
];

test("rule pins name link, parse and sorted workflow differences", async () => {
	const pinDifferences = await portfolioExport("pinDifferences");
	const workflow = { workflow: "workflow-b", version: 3 };
	const unchanged = { workflow: "workflow-d", version: 2 };
	const pinned = {
		link: "1".repeat(64),
		parse: "2".repeat(64),
		workflows: [unchanged, { workflow: "workflow-c", version: 7 }, workflow],
	};
	const current = {
		link: "3".repeat(64),
		parse: "4".repeat(64),
		workflows: [
			{ ...workflow, version: 4 },
			unchanged,
			{ workflow: "workflow-a", version: 1 },
		],
	};
	assert.deepEqual(
		pinDifferences({
			pinned,
			current: { ...pinned, workflows: pinned.workflows.toReversed() },
		}),
		[],
	);
	assert.deepEqual(pinDifferences({ pinned, current }), [
		{ pin: "link" },
		{ pin: "parse" },
		{ pin: "workflow", workflow: "workflow-a", pinned: null, current: 1 },
		{ pin: "workflow", workflow: "workflow-b", pinned: 3, current: 4 },
		{ pin: "workflow", workflow: "workflow-c", pinned: 7, current: null },
	]);
});

function gapCount(
	cohort: string,
	parked: boolean,
	source: string,
	reason: string,
	count = 1,
) {
	return { cohort, parked, source, reason, count };
}

function decisionCount(
	cohort: string,
	parked: boolean,
	source: string,
	evidence: string,
	disposition: string,
	count = 1,
) {
	return { cohort, parked, source, evidence, disposition, count };
}

test("portfolio summary counts and sorts deals, decisions, exceptions and source gaps", async () => {
	const portfolioSummary = await portfolioExport("portfolioSummary");
	const openDecision = (
		id: string,
		disposition: string,
		issue: string | null = null,
	) => ({
		...cedarAction,
		id,
		state: disposition,
		issue,
	});
	const gap = (deal: string, reason: string, locator: string) => ({
		deal,
		source: "mail",
		reason,
		locator,
	});
	const input = {
		scope: {
			[willow]: scope[willow],
			[aspen]: scope[aspen],
			[birch]: scope[birch],
			"synthetic-open-with-no-facts": scope[cedar],
			[cedar]: scope[cedar],
		},
		decisions: [
			openDecision("action-verify", "unresolved", "unverified_source"),
			outsideAction,
			savedDate,
			{ ...aspenLease, id: "parked-ambiguity", deal: birch },
			{ ...aspenLease, id: "open-ambiguity", deal: cedar },
			aspenLease,
			aspenCopy,
			openDecision("action-blocked", "unresolved", "missing_prerequisite"),
			openDecision("action-partner", "unresolved", "needs_partner_save"),
			openDecision("action-protected", "protected"),
			{
				...cedarAction,
				id: "action-mail-underscore",
				source: { ...cedarAction.source, kind: "mail_" },
			},
			openDecision("action-present", "already_present"),
			clearedTarget,
			openDecision("action-two", "insert"),
			{
				...cedarAction,
				id: "action-mail-zero",
				source: { ...cedarAction.source, kind: "mail0" },
			},
			cedarAction,
		],
		unavailable: [
			gap(outside, "unsupported", "mail/outside"),
			gap(cedar, "unsupported", "mail/cedar-2020"),
			gap(birch, "unsupported", "mail/birch-2020"),
			gap(birch, "out_of_retention", "mail/birch-2018"),
			gap(birch, "unreadable", "mail/birch-2022"),
			gap(birch, "unreadable", "mail/birch-2023"),
			...unavailable,
		],
	};
	assert.deepEqual(portfolioSummary(input), {
		deals: [
			{ cohort: "open", parked: false, count: 2 },
			{ cohort: "open", parked: true, count: 1 },
			{ cohort: "closed_won", parked: false, count: 1 },
			{ cohort: "lost", parked: false, count: 1 },
		],
		decisions: [
			decisionCount("open", false, "document_store", "document", "unresolved"),
			decisionCount("open", false, "mail0", "next_step", "insert"),
			decisionCount("open", false, "mail_", "next_step", "insert"),
			decisionCount("open", false, "old_system", "deal_plan_date", "protected"),
			decisionCount("open", false, "old_system", "next_step", "insert", 2),
			decisionCount(
				"open",
				false,
				"old_system",
				"next_step",
				"already_present",
			),
			decisionCount("open", false, "old_system", "next_step", "protected"),
			decisionCount("open", false, "old_system", "next_step", "unresolved", 3),
			decisionCount("open", true, "document_store", "document", "unresolved"),
			decisionCount(
				"closed_won",
				false,
				"document_store",
				"document",
				"unresolved",
				2,
			),
			decisionCount(
				"lost",
				false,
				"old_system",
				"critical_date",
				"already_present",
			),
			decisionCount(
				"outside",
				false,
				"old_system",
				"next_step",
				"out_of_scope",
			),
		],
		exceptions: [
			{ issue: "ambiguous_match", owner: "partner", groups: 3, items: 4 },
			{ issue: "needs_partner_save", owner: "partner", groups: 1, items: 1 },
			{ issue: "missing_prerequisite", owner: "operator", groups: 1, items: 1 },
			{ issue: "unverified_source", owner: "operator", groups: 1, items: 1 },
		],
		unavailable: [
			gapCount("open", false, "mail", "unsupported"),
			gapCount("open", true, "calendar", "unsupported"),
			gapCount("open", true, "mail", "unreadable", 2),
			gapCount("open", true, "mail", "out_of_retention"),
			gapCount("open", true, "mail", "unsupported"),
			gapCount("closed_won", false, "document_store", "unreadable"),
			gapCount("lost", false, "mail", "out_of_retention"),
			gapCount("outside", false, "mail", "unsupported"),
		],
	});
	assert.deepEqual(
		portfolioSummary({ scope: {}, decisions: [], unavailable: [] }),
		{
			deals: [],
			decisions: [],
			exceptions: [],
			unavailable: [],
		},
	);
});

test("serialized portfolio summary excludes private identifiers and values", async () => {
	const portfolioSummary = await portfolioExport("portfolioSummary");
	const privateDecisions = decisions.map((decision) =>
		decision.source.record === "target-cedar-1"
			? { ...decision, before: { ...decision.before, target_on: "2026-12-22" } }
			: decision,
	);
	const text = JSON.stringify(
		portfolioSummary({ scope, decisions: privateDecisions, unavailable }),
	);
	const privateStrings = [
		...Object.keys(scope),
		outside,
		"Example Cedar Dental",
		...decisions.flatMap(({ id, source }) => [
			id,
			source.record,
			source.revision,
		]),
		...unavailable.map(({ locator }) => locator),
	];
	for (const value of privateStrings) {
		assert.ok(!text.includes(value), `summary leaked ${value}`);
	}
	for (const { before, after } of privateDecisions) {
		for (const value of [
			...Object.values(before ?? {}),
			...Object.values(after),
		]) {
			if (typeof value === "string" || value === 12500) {
				assert.ok(
					!text.includes(JSON.stringify(value)),
					`summary leaked a row value: ${value}`,
				);
			}
		}
	}
});

function exceptionItem(
	{
		id,
		table,
		source,
		reason,
	}: Pick<(typeof decisions)[number], "id" | "table" | "source" | "reason">,
	alternatives: Record<string, unknown>[],
) {
	return { id, evidence: table, source, reason, alternatives };
}

test("exceptions group unresolved facts by deal and issue and keep source gaps separate", async () => {
	const exceptionGroups = await portfolioExport("exceptionGroups");
	const savedRow = { name: "Saved lease", version: 1 };
	const proposalA = { name: "Proposed lease A", version: 2 };
	const proposalB = { name: "Proposed lease B", version: 2 };
	const proposalC = { name: "Proposed lease C", version: 2 };
	const first = {
		...aspenLease,
		id: "a",
		key: { deal_id: aspen, version: 2 },
		slots: [{ chain: "aspen-lease", active: true }],
		before: savedRow,
		after: proposalA,
	};
	const targetSibling = {
		...first,
		id: "b",
		key: { version: 2, deal_id: aspen },
		slots: [{ chain: "other-chain", active: true }],
		before: null,
		after: proposalB,
	};
	const slotSibling = {
		...first,
		id: "c",
		key: { deal_id: aspen, version: 3 },
		slots: [{ active: true, chain: "aspen-lease" }],
		before: null,
		after: proposalC,
	};
	const duplicate = {
		...first,
		id: "d",
		before: null,
		after: { version: 2, name: "Proposed lease A" },
	};
	const unrelated = {
		...first,
		id: "e",
		key: { deal_id: aspen, version: 4 },
		slots: [{ chain: "unrelated", active: true }],
		before: null,
		after: { name: "Unrelated lease" },
	};
	const otherTable = {
		...slotSibling,
		id: "f",
		table: "lease_version",
		after: { name: "Other table" },
	};
	const protectedDecision = {
		...first,
		id: "0",
		state: "protected",
		issue: null,
		after: { name: "Partner value" },
	};
	const otherIssue = {
		...first,
		id: "g",
		issue: "missing_identity",
		before: null,
		after: { name: "Unmapped lease" },
	};
	const partnerIssue = {
		...otherIssue,
		id: "h",
		issue: "needs_partner_save",
		after: { name: "Proposed partner save" },
	};
	const otherDeal = {
		...slotSibling,
		id: "i",
		deal: birch,
		key: { deal_id: birch, version: 3 },
		after: { name: "Birch lease" },
	};
	const gap = {
		deal: aspen,
		source: "mail",
		reason: "out_of_retention",
		locator: "mail/aspen-invoice",
	};
	const gaps = [gap, ...unavailable];
	assert.deepEqual(
		exceptionGroups({
			scope,
			decisions: [
				otherDeal,
				otherIssue,
				unrelated,
				duplicate,
				slotSibling,
				targetSibling,
				protectedDecision,
				{
					...first,
					id: "j",
					state: "insert",
					issue: null,
					after: { name: "Ready lease" },
				},
				{
					...first,
					id: "k",
					state: "already_present",
					issue: null,
					after: { name: "Recorded lease" },
				},
				otherTable,
				partnerIssue,
				first,
			],
			unavailable: gaps,
		}),
		{
			groups: [
				{
					deal: aspen,
					cohort: "closed_won",
					parked: false,
					issue: "ambiguous_match",
					owner: "partner",
					items: [
						exceptionItem(first, [savedRow, proposalA, proposalB, proposalC]),
						exceptionItem(targetSibling, [proposalA, proposalB]),
						exceptionItem(slotSibling, [proposalA, proposalC]),
						exceptionItem(duplicate, [proposalA, proposalB, proposalC]),
						exceptionItem(unrelated, [unrelated.after]),
						exceptionItem(otherTable, [otherTable.after]),
					],
				},
				{
					deal: aspen,
					cohort: "closed_won",
					parked: false,
					issue: "needs_partner_save",
					owner: "partner",
					items: [exceptionItem(partnerIssue, [partnerIssue.after])],
				},
				{
					deal: aspen,
					cohort: "closed_won",
					parked: false,
					issue: "missing_identity",
					owner: "operator",
					items: [exceptionItem(otherIssue, [otherIssue.after])],
				},
				{
					deal: birch,
					cohort: "open",
					parked: true,
					issue: "ambiguous_match",
					owner: "partner",
					items: [exceptionItem(otherDeal, [otherDeal.after])],
				},
			],
			unavailable: [
				{
					deal: aspen,
					cohort: "closed_won",
					parked: false,
					sources: [
						{
							source: "mail",
							reason: "out_of_retention",
							locator: "mail/aspen-invoice",
						},
						{
							source: "document_store",
							reason: "unreadable",
							locator: "documents/example-aspen-scan-7",
						},
					],
				},
				{
					deal: birch,
					cohort: "open",
					parked: true,
					sources: [
						{
							source: "calendar",
							reason: "unsupported",
							locator: "calendar/example-birch-2021",
						},
					],
				},
				{
					deal: willow,
					cohort: "lost",
					parked: false,
					sources: [
						{
							source: "mail",
							reason: "out_of_retention",
							locator: "mail/example-willow-2019",
						},
					],
				},
			],
		},
	);
});

test("bundle outcome preserves write order, recovers whole bundles and names the first stale key", async () => {
	const bundleOutcome = await portfolioExport("bundleOutcome");
	const parent = cedarAction;
	const child = {
		...proposal(cedar, "deal_plan_date", "child", planSlot, {
			...planSlot,
			target_on: "2026-12-15",
		}),
		dependencies: [{ table: parent.table, key: parent.key }],
	};
	const planned = [child, parent];
	const parentKey = cedarActionKey;
	const childKey =
		'["deal_plan_date",[["deal_id","00000000-0000-4000-8000-0000000000c1"],["todo","market_survey"]]]';

	assert.deepEqual(
		bundleOutcome({
			planned,
			current: structuredClone([parent, child]),
			committed: [],
		}),
		{ status: "write", keys: [parentKey, childKey] },
	);
	const recoveredChild = saved(child, "7");
	const recoveredParent = saved(parent, "6");
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: [recoveredChild, recoveredParent],
			committed: [parentKey, childKey],
		}),
		{ status: "already_committed", keys: [childKey, parentKey] },
	);
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: [parent, recoveredChild],
			committed: [childKey],
		}),
		{ status: "stale", key: parentKey },
	);
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: [child, recoveredParent],
			committed: [parentKey],
		}),
		{ status: "stale", key: childKey },
	);

	const changes = {
		"missing target": [],
		"changed key": [
			{ ...child, key: { deal_id: cedar, todo: "another_todo" } },
		],
		"changed ID": [{ ...child, id: "different-source-id" }],
		"protected slot": [{ ...child, state: "protected" }],
		"unrecovered saved row": [recoveredChild],
		"changed values": [
			{ ...child, after: { ...child.after, target_on: "2026-12-16" } },
		],
		"changed source": [
			{ ...child, source: { ...child.source, revision: "later-export" } },
		],
		"changed dependencies": [{ ...child, dependencies: [] }],
		"changed saved row": [{ ...child, before: child.after }],
		"changed audit cursor": [{ ...child, lastAudit: "7" }],
	};
	for (const [reason, changed] of Object.entries(changes)) {
		assert.deepEqual(
			bundleOutcome({
				planned,
				current: [{ ...parent, lastAudit: "8" }, ...changed],
				committed: [],
			}),
			{ status: "stale", key: childKey },
			reason,
		);
	}
});

test("Wave 3 replay returns all eight drawn portfolio observations", async () => {
	const summary = {
		deals: [
			{ cohort: "open", parked: false, count: 1 },
			{ cohort: "open", parked: true, count: 1 },
			{ cohort: "closed_won", parked: false, count: 1 },
			{ cohort: "lost", parked: false, count: 1 },
		],
		decisions: [
			decisionCount("open", false, "old_system", "deal_plan_date", "protected"),
			decisionCount("open", false, "old_system", "next_step", "insert"),
			decisionCount("open", true, "document_store", "document", "insert"),
			decisionCount(
				"closed_won",
				false,
				"document_store",
				"document",
				"unresolved",
				2,
			),
			decisionCount(
				"closed_won",
				false,
				"old_system",
				"commission_payment",
				"unresolved",
			),
			decisionCount(
				"lost",
				false,
				"old_system",
				"critical_date",
				"already_present",
			),
			decisionCount("lost", false, "old_system", "lease_version", "unresolved"),
			decisionCount(
				"outside",
				false,
				"old_system",
				"next_step",
				"out_of_scope",
			),
		],
		exceptions: [
			{ issue: "ambiguous_match", owner: "partner", groups: 1, items: 2 },
			{ issue: "contradictory_fact", owner: "partner", groups: 1, items: 1 },
			{ issue: "needs_partner_save", owner: "partner", groups: 1, items: 1 },
		],
		unavailable: [
			gapCount("open", true, "calendar", "unsupported"),
			gapCount("closed_won", false, "document_store", "unreadable"),
			gapCount("lost", false, "mail", "out_of_retention"),
		],
	};
	const alternatives = [aspenLease.after, aspenCopy.after];
	const expectedGroups = {
		groups: [
			{
				deal: aspen,
				cohort: "closed_won",
				parked: false,
				issue: "ambiguous_match",
				owner: "partner",
				items: [
					exceptionItem(aspenLease, alternatives),
					exceptionItem(aspenCopy, alternatives),
				],
			},
			{
				deal: aspen,
				cohort: "closed_won",
				parked: false,
				issue: "needs_partner_save",
				owner: "partner",
				items: [exceptionItem(installment, [installment.after])],
			},
			{
				deal: willow,
				cohort: "lost",
				parked: false,
				issue: "contradictory_fact",
				owner: "partner",
				items: [exceptionItem(willowVersion, [willowVersion.after])],
			},
		],
		unavailable: [
			{
				deal: aspen,
				cohort: "closed_won",
				parked: false,
				sources: [
					{
						source: "document_store",
						reason: "unreadable",
						locator: "documents/example-aspen-scan-7",
					},
				],
			},
			{
				deal: birch,
				cohort: "open",
				parked: true,
				sources: [
					{
						source: "calendar",
						reason: "unsupported",
						locator: "calendar/example-birch-2021",
					},
				],
			},
			{
				deal: willow,
				cohort: "lost",
				parked: false,
				sources: [
					{
						source: "mail",
						reason: "out_of_retention",
						locator: "mail/example-willow-2019",
					},
				],
			},
		],
	};
	const pinDifferences = await portfolioExport("pinDifferences");
	const portfolioSummary = await portfolioExport("portfolioSummary");
	const exceptionGroups = await portfolioExport("exceptionGroups");
	const bundleOutcome = await portfolioExport("bundleOutcome");
	const preview = { scope, decisions, unavailable };
	const planned = [cedarAction];

	assert.deepEqual(
		pinDifferences({
			pinned: pinnedRules,
			current: structuredClone(pinnedRules),
		}),
		[],
		"manifest.pins_match",
	);
	assert.deepEqual(
		pinDifferences({ pinned: pinnedRules, current: publishedRules }),
		[{ pin: "workflow", workflow: leaseWorkflow, pinned: 3, current: 4 }],
		"manifest.workflow_moved",
	);
	assert.deepEqual(portfolioSummary(preview), summary, "rehearsal.summary");
	assert.deepEqual(
		exceptionGroups(preview),
		expectedGroups,
		"exceptions.grouped",
	);
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: structuredClone(planned),
			committed: [],
		}),
		{ status: "write", keys: [cedarActionKey] },
		"apply.fresh_bundle",
	);
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: [saved(cedarAction, "0")],
			committed: [cedarActionKey],
		}),
		{ status: "already_committed", keys: [cedarActionKey] },
		"apply.resume_after_crash",
	);
	assert.deepEqual(
		bundleOutcome({
			planned,
			current: [
				{
					...cedarAction,
					state: "protected",
					reason: "prior decision in this slot",
					lastAudit: "611",
				},
			],
			committed: [],
		}),
		{ status: "stale", key: cedarActionKey },
		"apply.partner_saved_since",
	);
	assert.deepEqual(
		portfolioSummary({
			...preview,
			decisions: decisions.map((decision) =>
				decision === cedarAction || decision === birchPlan
					? saved(decision, "512")
					: decision,
			),
		}),
		{
			...summary,
			decisions: summary.decisions.map((row) =>
				row.disposition === "insert"
					? { ...row, disposition: "already_present" }
					: row,
			),
		},
		"rehearsal.second_run",
	);
});
