import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { checkPrBody } from "./check-pr-body.ts";

const valid = `Closes #12

## What changed and why
The deals board now shows the closing date.

## How you can check it
Success: open a deal and see its closing date.
Failure: the closing date is blank.

## How to stop or reverse it
Revert this pull request.

Risk: low — display only.
`;

const without = (text: string) => valid.replace(text, "");

test("a complete explanation passes", () => {
	assert.deepEqual(checkPrBody(valid), []);
});

test("bulleted and bold labels pass", () => {
	const body = valid
		.replace("Success:", "- **Success:**")
		.replace("Failure:", "* **Failure:**")
		.replace("Risk: low —", "- **Risk:** medium -");
	assert.deepEqual(checkPrBody(body), []);
});

test("headings match regardless of case and trailing spaces", () => {
	assert.deepEqual(
		checkPrBody(
			valid.replace("## What changed and why", "## what changed AND why  "),
		),
		[],
	);
});

test("smaller subheadings stay inside their section", () => {
	const body = valid.replace("The deals board", "### Details\nThe deals board");
	assert.deepEqual(checkPrBody(body), []);
});

for (const heading of [
	"What changed and why",
	"How you can check it",
	"How to stop or reverse it",
]) {
	test(`missing "${heading}" fails`, () => {
		assert.deepEqual(checkPrBody(without(`## ${heading}`)), [
			`Missing "## ${heading}" section.`,
		]);
	});
}

test("an empty section fails", () => {
	const body = without("The deals board now shows the closing date.");
	assert.deepEqual(checkPrBody(body), ['"## What changed and why" is empty.']);
});

test("a section holding only an HTML comment is empty", () => {
	const body = valid.replace("Revert this pull request.", "<!-- say how -->");
	assert.deepEqual(checkPrBody(body), [
		'"## How to stop or reverse it" is empty.',
	]);
});

test("nested or split comment markers cannot hide or spoof a heading", () => {
	const spoof = valid.replace(
		"## What changed and why",
		"<!<!---->-- ## What changed and why -->",
	);
	assert.deepEqual(checkPrBody(spoof), [
		'Missing "## What changed and why" section.',
	]);
	const hidden = valid.replace(
		"Revert this pull request.",
		"<!-- a <!-- b --> c -->Revert this pull request.",
	);
	assert.deepEqual(checkPrBody(hidden), []);
});

test("missing or empty Success fails", () => {
	const message = [
		'"## How you can check it" needs a filled-in "Success:" line.',
	];
	assert.deepEqual(
		checkPrBody(without("Success: open a deal and see its closing date.")),
		message,
	);
	assert.deepEqual(
		checkPrBody(without(" open a deal and see its closing date.")),
		message,
	);
});

test("a Success line inside a code fence does not count", () => {
	const body = valid.replace(
		"Success: open a deal and see its closing date.",
		"```\nSuccess: example\n```",
	);
	assert.deepEqual(checkPrBody(body), [
		'"## How you can check it" needs a filled-in "Success:" line.',
	]);
});

test("missing or empty Failure fails", () => {
	const message = [
		'"## How you can check it" needs a filled-in "Failure:" line.',
	];
	assert.deepEqual(
		checkPrBody(without("Failure: the closing date is blank.")),
		message,
	);
	assert.deepEqual(
		checkPrBody(without(" the closing date is blank.")),
		message,
	);
});

test("missing, unknown or unexplained Risk fails", () => {
	const message = ['Needs a "Risk: low|medium|high — reason" line.'];
	assert.deepEqual(checkPrBody(without("Risk: low — display only.")), message);
	assert.deepEqual(
		checkPrBody(valid.replace("Risk: low", "Risk: critical")),
		message,
	);
	assert.deepEqual(
		checkPrBody(valid.replace("Risk: low", "Risk: lowest")),
		message,
	);
	assert.deepEqual(checkPrBody(without(" display only.")), message);
});

test("headings inside a code fence do not count", () => {
	const body = `\`\`\`
${valid}
\`\`\`
`;
	assert.equal(checkPrBody(body).length, 4);
});

test("a code fence cannot end a section early", () => {
	const body = valid.replace(
		"Revert this pull request.",
		"```\n## Not a heading\n```",
	);
	assert.deepEqual(checkPrBody(body), []);
});

const script = fileURLToPath(new URL("./check-pr-body.ts", import.meta.url));
const run = (body: string) =>
	spawnSync(process.execPath, [script], {
		env: { ...process.env, PR_BODY: body },
		encoding: "utf8",
	});

test("the command exits 0 on a complete explanation", () => {
	assert.equal(run(valid).status, 0);
});

test("the command exits 1 and names what is missing", () => {
	const result = run(without("Risk: low — display only."));
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Risk:/);
});
