import assert from "node:assert/strict";
import { test } from "node:test";
import { docEventLabels, plainDocText } from "./doc-work-text.ts";

const deal = "0a1b2c3d-1111-4222-8333-444455556666";
const contact = "1a1b2c3d-1111-4222-8333-444455556666";
const unknown = "9A1B2C3D-1111-4222-8333-444455556666";
const names = new Map([
	[deal, "Example Dental Relocation"],
	[contact, "Casey Example"],
]);
const internal =
	/[a-z0-9]+_[a-z0-9_]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test("every Doc event kind reads as a plain label wherever evidence names it", () => {
	for (const [kind, label] of Object.entries(docEventLabels)) {
		assert.doesNotMatch(label, internal);
		const inside = label[0]?.toLowerCase() + label.slice(1);
		for (const slug of [kind, kind.replaceAll("_", "-")])
			for (const [stored, shown] of [
				[slug, label],
				[`Found it. ${slug} again.`, `Found it. ${label} again.`],
				[`Flagged ${slug} today.`, `Flagged ${inside} today.`],
				[
					`(event ${slug}, detected today)`,
					`(event ${inside}, detected today)`,
				],
			] as const)
				assert.equal(plainDocText(stored), shown);
		const evidence = `${kind} event ${unknown} for deal ${deal} (event_id: ${unknown}), ${kind}.`;
		assert.doesNotMatch(plainDocText(evidence, names), internal);
		assert.doesNotMatch(plainDocText(evidence), internal);
	}
});

test("a record ID becomes the record's name, or a plain label when no name is known", () => {
	for (const [stored, shown] of [
		[
			`For deal ${deal}, phase: research.`,
			"For deal Example Dental Relocation, phase: research.",
		],
		[
			`For deal ${unknown}, phase: research.`,
			"For linked deal, phase: research.",
		],
		[`Deal ${unknown} is quiet.`, "Linked deal is quiet."],
		[`deal_id=${deal}`, "Deal Example Dental Relocation"],
		[`deal_id: ${unknown}`, "Linked deal"],
		[`The party ${contact} asked.`, "The contact Casey Example asked."],
		[
			`Email activity ${unknown} from casey@example.test`,
			"Email activity from casey@example.test",
		],
		[`Email thread ${unknown}`, "Email thread"],
		[
			`Latest email activity ${unknown}, subject "Plans"`,
			'Latest email activity, subject "Plans"',
		],
		[`Example Dental (${deal}) is quiet.`, "Example Dental is quiet."],
		[`The reply (id: ${unknown}) is due.`, "The reply is due."],
		[`The plan (deal ${unknown}) is due.`, "The plan (linked deal) is due."],
		[
			`See ${deal} and ${unknown}.`,
			"See Example Dental Relocation and linked record.",
		],
		[
			`Open https://example.test/deals?deal=${deal} first.`,
			"Open linked record first.",
		],
		[unknown, "Linked record"],
		[`id: ${deal}`, "Example Dental Relocation"],
		[`The plan (id ${unknown}, pending)`, "The plan (linked record, pending)"],
	] as const)
		assert.equal(plainDocText(stored, names), shown);
});

test("plain words, addresses, links and file names keep their text", () => {
	assert.equal(
		plainDocText("The deal is in site_selection."),
		"The deal is in site selection.",
	);
	for (const text of [
		"The reply is due.\n\n• Call the office  today",
		"From casey_example@example.test about plan-2026-12-01.pdf",
		"Open https://example.test/plans/2026-12-01 for unit 2026-99-99",
		"The reply is pending.",
		"Read floor_plan.pdf and https://example.test/a_b?c_d=1",
		"Order 0a1b2c3d ships at 555-0100",
	])
		assert.equal(plainDocText(text), text);
});

test("dates, timestamps and the pending phase read the way partners say them", () => {
	for (const [stored, shown] of [
		["They emailed on 2026-11-05.", "They emailed on Nov 5."],
		[
			"Received 2026-11-05T20:25:33Z, flagged (2026-12-17).",
			"Received Nov 5, flagged (Dec 17).",
		],
		["Sent 2026-11-06T03:00:00+00:00", "Sent Nov 5"],
		["The lease ends 2028-01-31.", "The lease ends Jan 31, 2028."],
		["The deal is in the pending phase.", "The deal is still a prospect."],
		["It was still in pending phase", "It was still a prospect"],
		[
			"Move it out of the pending phase.",
			"Move it out of the Prospects phase.",
		],
	] as const)
		assert.equal(plainDocText(stored, new Map(), "2026-12-27"), shown);
});
