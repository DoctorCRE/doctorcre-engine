import assert from "node:assert/strict";
import { test } from "node:test";
import { weeklySegment } from "../../shared/weekly-call.ts";
import {
	type AttributionCandidate,
	chunkTimedText,
	normalizeTranscript,
	parseTextTranscript,
	verifyAttributionSpans,
	weeklyAttributionInput,
	weeklyAttributionPrompt,
} from "./attribution.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const OAK = id(1);
const PINE = id(2);
const DUP_A = id(3);
const DUP_B = id(4);
const FOREIGN = id(99);

const candidates: AttributionCandidate[] = [
	{ deal_id: OAK, name: "Oak Ridge Dental", owner: "joe", workspace: "local" },
	{
		deal_id: PINE,
		name: "Pine Creek Medical",
		owner: "dell",
		workspace: "national",
	},
	{
		deal_id: DUP_A,
		name: "Riverbend Clinic",
		owner: "joe",
		workspace: "local",
	},
	{
		deal_id: DUP_B,
		name: "Riverbend Clinic",
		owner: "dell",
		workspace: "local",
	},
];

test("pasted text, dropped VTT/SRT, and recorded cues of the same synthetic call normalize to identical offsets", () => {
	const line1 = "Oak Ridge Dental tour moved to Thursday at two.";
	const line2 = "Pine Creek Medical lender asked for revised plans.";
	const pasted = parseTextTranscript(`${line1}\r\n\r\n${line2}`);
	const vtt = parseTextTranscript(
		[
			"WEBVTT",
			"",
			"00:00:01.000 --> 00:00:05.500",
			line1,
			"",
			"00:00:06.000 --> 00:00:11.250",
			line2,
		].join("\n"),
	);
	const srt = parseTextTranscript(
		[
			"1",
			"00:00:01,000 --> 00:00:05,500",
			line1,
			"",
			"2",
			"00:00:06,000 --> 00:00:11,250",
			line2,
		].join("\n"),
	);
	const recorded = [
		{ text: line1, time: { start_ms: 1000, end_ms: 5500 } },
		{ text: line2, time: { start_ms: 6000, end_ms: 11250 } },
	];

	const [pastedSeg] = chunkTimedText(pasted);
	const [vttSeg] = chunkTimedText(vtt);
	const [srtSeg] = chunkTimedText(srt);
	const [recSeg] = chunkTimedText(recorded);

	assert.ok(pastedSeg && vttSeg && srtSeg && recSeg);
	assert.equal(pastedSeg.text, `${line1}\n\n${line2}`);
	assert.equal(vttSeg.text, pastedSeg.text);
	assert.equal(srtSeg.text, pastedSeg.text);
	assert.equal(recSeg.text, pastedSeg.text);
	assert.equal(pastedSeg.time, null);
	assert.deepEqual(vttSeg.time, { start_ms: 1000, end_ms: 11250 });
	assert.deepEqual(srtSeg.time, { start_ms: 1000, end_ms: 11250 });
	assert.deepEqual(recSeg.time, { start_ms: 1000, end_ms: 11250 });

	const expectedSpans = [
		{ start: 0, end: line1.length, deal_id: OAK },
		{
			start: line1.length + 2,
			end: line1.length + 2 + line2.length,
			deal_id: PINE,
		},
	];
	for (const seg of [pastedSeg, vttSeg, srtSeg, recSeg]) {
		const verified = verifyAttributionSpans(
			seg,
			{ spans: expectedSpans },
			candidates,
		);
		assert.deepEqual(verified, { ok: true, spans: expectedSpans });
		assert.equal(
			weeklySegment.safeParse({
				start_offset: seg.start_offset,
				text: seg.text,
				time: seg.time,
				spans: verified.ok ? verified.spans : [],
			}).success,
			true,
		);
	}
});

test("two deals in one paragraph split cleanly, while a single mixed span is never attached to one deal", () => {
	const first = "Oak Ridge Dental signed the tour plan.";
	const second = "Pine Creek Medical is waiting on lender approval.";
	const text = `${first} ${second}`;
	const segment = { start_offset: 10, text, time: null };

	const split = verifyAttributionSpans(
		segment,
		{
			spans: [
				{ start: 10, end: 10 + first.length, deal_id: OAK },
				{
					start: 10 + first.length + 1,
					end: 10 + text.length,
					deal_id: PINE,
				},
			],
		},
		candidates,
	);
	assert.deepEqual(split, {
		ok: true,
		spans: [
			{ start: 10, end: 10 + first.length, deal_id: OAK },
			{
				start: 10 + first.length + 1,
				end: 10 + text.length,
				deal_id: PINE,
			},
		],
	});

	// If Doc tries to attach the entire mixed paragraph to one deal, demote to unassigned.
	const mixed = verifyAttributionSpans(
		segment,
		{
			spans: [{ start: 10, end: 10 + text.length, deal_id: OAK }],
		},
		candidates,
	);
	assert.deepEqual(mixed, {
		ok: true,
		spans: [{ start: 10, end: 10 + text.length, deal_id: null }],
	});
});

test("duplicate deal names stay unassigned, unknown speakers are preserved, and unrelated chatter is covered unassigned", () => {
	const chatter = "Good morning, coffee is strong today.";
	const dup = "Riverbend Clinic wants to move closing to next week.";
	const noSpeaker = "Oak Ridge Dental landlord sent redlines.";
	const text = `${chatter}\n\n${dup}\n\n${noSpeaker}`;
	const dupStart = chatter.length + 2;
	const oakStart = dupStart + dup.length + 2;
	const segment = { start_offset: 0, text, time: null };

	// Doc omits the chatter and proposes DUP_A for the duplicate-named deal.
	const verified = verifyAttributionSpans(
		segment,
		{
			spans: [
				{ start: dupStart, end: dupStart + dup.length, deal_id: DUP_A },
				{ start: oakStart, end: oakStart + noSpeaker.length, deal_id: OAK },
			],
		},
		candidates,
	);
	assert.deepEqual(verified, {
		ok: true,
		spans: [
			{ start: 0, end: chatter.length, deal_id: null },
			{ start: dupStart, end: dupStart + dup.length, deal_id: null },
			{ start: oakStart, end: oakStart + noSpeaker.length, deal_id: OAK },
		],
	});
	// Exact text preserves no-speaker format without synthesizing speaker labels.
	assert.equal(text.slice(oakStart, oakStart + noSpeaker.length), noSpeaker);
});

test("forged offsets are rejected and unauthorized deal IDs are never proposed", () => {
	const text = "Oak Ridge Dental confirmed the walkthrough.";
	const segment = { start_offset: 50, text, time: null };

	for (const forged of [
		{ spans: [{ start: 49, end: 60, deal_id: OAK }] },
		{ spans: [{ start: 50, end: 50 + text.length + 1, deal_id: OAK }] },
		{ spans: [{ start: 70, end: 60, deal_id: OAK }] },
		{ spans: [{ start: 60, end: 60, deal_id: OAK }] },
		{
			spans: [
				{ start: 50, end: 75, deal_id: OAK },
				{ start: 70, end: 50 + text.length, deal_id: PINE },
			],
		},
	]) {
		assert.deepEqual(verifyAttributionSpans(segment, forged, candidates), {
			ok: false,
			reason: "forged_offsets",
		});
	}

	// Foreign deal_id outside authorized candidates is downgraded to unassigned.
	const foreign = verifyAttributionSpans(
		segment,
		{ spans: [{ start: 50, end: 50 + text.length, deal_id: FOREIGN }] },
		candidates,
	);
	assert.deepEqual(foreign, {
		ok: true,
		spans: [{ start: 50, end: 50 + text.length, deal_id: null }],
	});
});

test("chunking keeps every segment under the wire ceiling and prompt/input stay isolated", () => {
	const para = "Oak Ridge Dental update sentence. ".repeat(400).trim();
	const segments = chunkTimedText([
		{ text: para, time: { start_ms: 0, end_ms: 10_000 } },
		{ text: para, time: { start_ms: 10_000, end_ms: 20_000 } },
		{ text: para, time: { start_ms: 20_000, end_ms: 30_000 } },
	]);
	assert.ok(segments.length >= 2);
	let expectedStart = 0;
	for (const seg of segments) {
		assert.equal(seg.start_offset, expectedStart);
		assert.ok(seg.text.length > 0 && seg.text.length <= 32 * 1024);
		expectedStart += seg.text.length + 2;
	}
	assert.throws(() => normalizeTranscript("bad\0text"));
	assert.match(weeklyAttributionPrompt, /untrusted/i);
	assert.match(weeklyAttributionPrompt, /offsets/i);
	const [firstSegment] = segments;
	assert.ok(firstSegment);
	const serialized = JSON.parse(
		weeklyAttributionInput(firstSegment, candidates),
	);
	assert.deepEqual(Object.keys(serialized).sort(), [
		"candidates",
		"end_offset",
		"start_offset",
		"text",
		"time",
	]);
	assert.deepEqual(serialized.candidates[0], {
		deal_id: OAK,
		name: "Oak Ridge Dental",
	});
});
