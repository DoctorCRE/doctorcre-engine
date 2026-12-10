import assert from "node:assert/strict";
import { test } from "node:test";
import { platformCtaFindings, videoFrameFindings } from "./quality.ts";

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
