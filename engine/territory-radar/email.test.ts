import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { renderSnapshotEmail } from "./email.ts";

const { app_origin, snapshot_for_email, quiet_snapshot } = JSON.parse(
	readFileSync(
		new URL(
			"../../docs/territory-radar/replay-starting-state.json",
			import.meta.url,
		),
		"utf8",
	),
);
const expected = JSON.parse(
	readFileSync(
		new URL(
			"../../docs/territory-radar/expected-results.json",
			import.meta.url,
		),
		"utf8",
	),
);

test("weekly email copy matches both pinned results", () => {
	assert.equal(
		JSON.stringify(
			renderSnapshotEmail({
				snapshot: snapshot_for_email,
				origin: app_origin,
			}),
		),
		expected["email.partner_a"],
	);
	assert.equal(
		JSON.stringify(
			renderSnapshotEmail({
				snapshot: quiet_snapshot,
				origin: app_origin,
			}),
		),
		expected["email.quiet_week"],
	);
});

test("the email opens its own week's paper even after a later issue exists", () => {
	const { text } = renderSnapshotEmail({
		snapshot: { ...quiet_snapshot, week_of: "2026-11-30" },
		origin: app_origin,
	});
	assert.equal(
		text.split("\n").at(-1),
		`Open Territory Radar: ${new URL("/territory-radar?week=2026-11-30", app_origin).href}`,
	);
});
