import assert from "node:assert/strict";
import { test } from "node:test";
import {
	aiPatternFindings,
	platformCtaFindings,
	videoFrameFindings,
} from "./quality.ts";

test("bio-link calls to action are flagged on LinkedIn and Facebook", () => {
	for (const text of [
		"Link in my bio",
		"link in OUR bio",
		"link in the bio",
		"Link in bio",
	]) {
		for (const platform of ["linkedin", "facebook"])
			assert.equal(platformCtaFindings(platform, [{ text }]).length, 1);
		assert.deepEqual(platformCtaFindings("instagram", [{ text }]), []);
	}
	assert.deepEqual(
		platformCtaFindings("linkedin", [
			{ text: "See the link in the first comment." },
		]),
		[],
	);
});

const width = 90;
const height = 160;
const frame = (luma = 20) => new Uint8Array(width * height).fill(luma);

function paint(pixels: Uint8Array, x: number, y: number, luma = 225) {
	for (let row = y; row < y + 8; row++)
		pixels.fill(luma, row * width + x, row * width + x + 8);
}

test("a uniform opening is blank on both light and dark backgrounds", () => {
	for (const luma of [20, 230]) {
		assert.deepEqual(
			videoFrameFindings("Opening", frame(luma), width, height),
			["Opening frame is blank. Show the hook at 0 seconds."],
		);
	}
	const light = frame(230);
	paint(light, 40, 50, 20);
	assert.deepEqual(videoFrameFindings("Opening", light, width, height), []);
});

test("bright pixels report the sampled frame and reserved margin", () => {
	const safe = frame();
	paint(safe, 40, 65);
	assert.deepEqual(videoFrameFindings("Opening", safe, width, height), []);
	for (const [sample, margin, x, y] of [
		["Opening", "top", 40, 9],
		["Midpoint", "bottom", 40, 131],
		["Closing", "right", 79, 65],
	] as const) {
		const spill = frame();
		paint(spill, x, y);
		assert.deepEqual(videoFrameFindings(sample, spill, width, height), [
			`${sample} frame has bright content in the ${margin} safe-zone margin`,
		]);
	}
});

test("aiPatternFindings flags structural AI writing patterns with block labels and categories", () => {
	const cases: [string, string][] = [
		[
			"It's not just a lease, it's a long-term commitment.",
			"contrast-reframe template",
		],
		[
			"It is not just square footage, it is a patient pipeline.",
			"contrast-reframe template",
		],
		[
			"It's not about square footage, it's about patient flow.",
			"contrast-reframe template",
		],
		[
			"Negotiation isn't about winning. It's about timing.",
			"contrast-reframe template",
		],
		[
			"A lease audit isn't optional. It's essential.",
			"contrast-reframe template",
		],
		[
			"It\u2019s not just rent, it\u2019s your practice\u2019s runway.",
			"contrast-reframe template",
		],
		[
			"It's not just a lease \u2013 it's a growth plan.",
			"contrast-reframe template",
		],
		[
			"It's not just a lease - it's a growth plan.",
			"contrast-reframe template",
		],
		[
			"It's not about square footage \u2013 it's about patient flow.",
			"contrast-reframe template",
		],
		[
			"It's not about square footage - it's about patient flow.",
			"contrast-reframe template",
		],
		[
			"A lease audit isn't a nice-to-have \u2013 it's essential.",
			"contrast-reframe template",
		],
		[
			"A lease audit isn't a nice-to-have - it's essential.",
			"contrast-reframe template",
		],
		["No fluff. No jargon. Just clear lease terms.", "slogan fragment triplet"],
		["No hype, no pressure, just numbers.", "slogan fragment triplet"],
		["The result? Higher base rent for five years.", "teaser transition"],
		["The best part? You keep your existing suite.", "teaser transition"],
		["Here's why: landlords lock in escalations early.", "teaser transition"],
		["Here's the thing: notice deadlines rarely extend.", "teaser transition"],
		[
			"You missed the renewal date by one week. Let that sink in.",
			"teaser transition",
		],
		[
			"In today's fast-paced healthcare market, review your lease early.",
			"generic AI opener",
		],
		[
			"In the ever-evolving dental market, check CAM caps.",
			"generic AI opener",
		],
		[
			"In an era where buildout costs climb, negotiate allowance early.",
			"generic AI opener",
		],
		["Let's dive into the renewal option clause.", "generic AI opener"],
		[
			"Let's take a closer look at operating expense caps.",
			"generic AI opener",
		],
		[
			"It's important to note that notice must be sent in writing.",
			"filler signpost or chatbot ending",
		],
		[
			"It's worth noting that parking ratios vary by city.",
			"filler signpost or chatbot ending",
		],
		[
			"At the end of the day, location drives patient retention.",
			"filler signpost or chatbot ending",
		],
		[
			"In conclusion, read Section 4 before signing.",
			"filler signpost or chatbot ending",
		],
		[
			"So what are you waiting for? Call your broker.",
			"filler signpost or chatbot ending",
		],
		[
			"Start your journey today with a lease review.",
			"filler signpost or chatbot ending",
		],
		[
			"Check these before renewal:\n✅ Renewal notice deadline\n✅ CAM cap terms",
			"emoji-prefixed bullet line",
		],
		[
			"1️⃣ Confirm the notice window.\n2️⃣ Request the CAM ledger.",
			"emoji-prefixed bullet line",
		],
	];
	for (const [text, category] of cases) {
		const findings = aiPatternFindings([{ text }]);
		assert.ok(
			findings.some((finding) =>
				finding.startsWith(`Caption: AI writing pattern (${category}).`),
			),
			`Expected ${category} for ${JSON.stringify(text)}, got ${JSON.stringify(findings)}`,
		);
	}

	for (const token of [
		"delve",
		"tapestry",
		"myriad",
		"plethora",
		"game-changer",
		"supercharge",
		"skyrocket",
		"paradigm shift",
		"ever-evolving",
		"cutting-edge",
		"seamless",
		"seamlessly",
	]) {
		assert.deepEqual(
			aiPatternFindings([{ text: `Review this ${token} clause early.` }]),
			[
				`Caption: AI-slop token (${token}). “${token}” Name the concrete fact, change, or next step.`,
			],
			token,
		);
	}

	assert.deepEqual(
		aiPatternFindings(
			[
				{ text: "Check the notice deadline before renewing. {{link1}}" },
				{ text: "The result? You lock in a higher rate." },
				{ text: "Delve into Section 4 before touring." },
			],
			["{{link1}}"],
		),
		[
			"Slide 1: AI writing pattern (teaser transition). “The result?” Lead with the point.",
			"Slide 2: AI-slop token (delve). “Delve” Name the concrete fact, change, or next step.",
		],
	);
});

test("aiPatternFindings has zero false positives on plainspoken healthcare CRE copy", () => {
	const cleanCopy = [
		"Tenant leverage starts 18 months before lease expiration.",
		"The retail landscape near the hospital tightened this quarter.",
		"Ask for a robust HVAC inspection before accepting delivery.",
		"How dental owners navigate permit delays during a 6-month buildout.",
		"Did the landlord share the result?",
		"What happens if you miss the 180-day renewal notice window?",
		"The lease covers not just base rent, but operating expenses and parking.",
		"Not only does the renewal window close early, it also sets the new rate.",
		"The notice isn't about rent. It's due in 90 days.",
		"We had no broker. No lease was signed. Just a quick tour.",
		"Here's why the 180-day notice window matters for dental tenants.",
		"In an era of 7% rates, renewal terms matter.",
		"Check your renewal notice deadline before comparing a move. 😊",
		"Happy to walk through the CAM reconciliation anytime! 🙌",
		"📍 Plano, TX: 4,200 SF second-generation dental suite now available.",
		"🦷 New dental suite available near the hospital.",
		"👉 Read the assignment clause before signing.",
		"© 2026 Example Realty",
		"© 2026 Example Realty\n® Registered brokerage mark\n™ Practice Realty",
		"📍 Plano, TX: 4,200 SF suite available.\n\n👉 Message us for the floor plan.",
		"Checklist:\n• Renewal notice deadline\n• CAM cap\n• Parking ratio",
		"Steps:\n- Pull the original lease\n- Calendar the notice date",
		"Steps:\n1. Pull the original lease\n2. Calendar the notice date",
		"Read the full checklist at https://example.invalid/delve-into-seamless-leases.",
	];
	for (const text of cleanCopy) {
		assert.deepEqual(aiPatternFindings([{ text }]), [], text);
	}
});

test("short copy gets ordered, deduplicated rewrite cues without flagging literal CRE language", () => {
	const [opener, word, dash, list] = aiPatternFindings([
		{
			text: "I hope this email finds you well. Elevate the experience. Elevate it.\n\nA — B — C.\n\n- Site\n- Rent\n- Term\n- Parking",
		},
	]);
	assert.match(opener ?? "", /Caption.*finds you well.*Open with the reason/);
	assert.match(word ?? "", /Caption.*Elevate.*concrete/i);
	assert.match(dash ?? "", /Caption.*—.*period/i);
	assert.match(list ?? "", /Caption.*Site.*list/i);
	assert.equal(
		aiPatternFindings([{ text: "Elevate the experience. Elevate it." }]).length,
		1,
	);
	assert.deepEqual(
		aiPatternFindings([
			{
				text: "The landscape plan is complete. Unlock the door at noon. Financing leverage is 65%.",
			},
		]),
		[],
	);
	for (const text of [
		"Navigate today's complex landscape.",
		"Unlock new opportunities.",
		"Leverage our expertise.",
	])
		assert.equal(aiPatternFindings([{ text }]).length, 1, text);
});
