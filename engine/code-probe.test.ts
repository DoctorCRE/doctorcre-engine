import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

async function findings(
	markup: string,
	selectors: string[],
	extension = "tsx",
) {
	const root = mkdtempSync(join(tmpdir(), "probe-selectors-"));
	try {
		mkdirSync(join(root, "app"));
		writeFileSync(join(root, `app/view.${extension}`), markup);
		writeFileSync(
			join(root, "app/view.css"),
			selectors.map((selector) => `${selector} { color: red; }`).join("\n"),
		);
		const run = spawnSync(
			process.execPath,
			["scripts/code-probe/code-probe.mjs", "--dir", root, "--probes", "P08"],
			{ encoding: "utf8" },
		);
		assert.ok(run.status === 0 || run.status === 1, run.stderr);
		const report: { findings: { message: string }[] } = JSON.parse(run.stdout);
		return report.findings.map((finding) => finding.message);
	} finally {
		rmSync(root, { recursive: true });
	}
}

test("finds classes and IDs after arrow attributes", async () => {
	assert.deepEqual(
		await findings(
			'const view = <button onClick={() => save()} className="foo" id="bar" />;',
			[".foo", "#bar"],
		),
		[],
	);
});

test("finds classes after comparisons and nested braces", async () => {
	assert.deepEqual(
		await findings(
			'const view = <button disabled={a > b} style={{ width: 1 }} className="baz" />;',
			[".baz"],
		),
		[],
	);
});

test("finds classes in multiline expressions after strings and templates", async () => {
	const source =
		'const view = <button title={ok ? `value > ${item}` : ">"} className={ok ?\n "x" : "y"} />;';
	assert.deepEqual(await findings(source, [".x", ".y"]), []);
});

test("finds classes and IDs in HTML and HTML templates", async () => {
	assert.deepEqual(
		await findings(
			'<div class="plain" id="target"></div>',
			[".plain", "#target"],
			"html",
		),
		[],
	);
	assert.deepEqual(
		await findings(
			'const html = `<div class="templated" id="template-id"></div>`;',
			[".templated", "#template-id"],
			"js",
		),
		[],
	);
});

test("finds classes before interpolated HTML attributes", async () => {
	const source =
		'const html = `<ol class="stops" aria-label="${complete ? "Visited" : "Tour"}"></ol>`;';
	assert.deepEqual(await findings(source, [".stops"], "js"), []);
});

test("finds classes and IDs around standalone HTML interpolations", async () => {
	const source =
		'const html = `<div class="before" ${attrs} id="after"></div>`;';
	assert.deepEqual(await findings(source, [".before", "#after"], "js"), []);
});

test("finds classes and IDs around unquoted HTML interpolations", async () => {
	const source =
		'const html = `<div class="before" data-x=${ok ? "a" : "b"} id="after"></div>`;';
	assert.deepEqual(await findings(source, [".before", "#after"], "js"), []);
});

test("finds selector candidates in unquoted HTML interpolations", async () => {
	const source =
		'const html = `<div class=${ok ? "active" : "idle"} id=${ok ? "first" : "second"}></div>`;';
	assert.deepEqual(
		await findings(source, [".active", ".idle", "#first", "#second"], "js"),
		[],
	);
	assert.deepEqual(
		await findings(
			'const html = `<div class=${"literal"} id=${"target"}></div>`;',
			[".literal", "#target"],
			"js",
		),
		[],
	);
});

test("ignores braces and arrows in expression comments and finds nested tags", async () => {
	const source =
		'const view = <Box item={<span className="inside" />} onClick={() => { /* } > */ save(); }} className={ok ? "outer" : "idle"} />;';
	assert.deepEqual(await findings(source, [".inside", ".outer", ".idle"]), []);
});
