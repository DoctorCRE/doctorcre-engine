import assert from "node:assert/strict";
import { test } from "node:test";
import { platformRefusals, xWeightedLength } from "./rules.ts";

test("X measures NFC code points and charges 23 per URL", () => {
	assert.equal(
		xWeightedLength(
			"e\u0301🙂 https://example.test/long-path http://example.test",
		),
		51,
	);
	for (const code of [
		0, 0x10ff, 0x2000, 0x200d, 0x2010, 0x201f, 0x2032, 0x2037,
	])
		assert.equal(xWeightedLength(String.fromCodePoint(code)), 1);
	for (const code of [0x1100, 0x1fff, 0x200e, 0x2020, 0x2031, 0x2038, 0x1f642])
		assert.equal(xWeightedLength(String.fromCodePoint(code)), 2);
});

test("each platform accepts its text limit and refuses one more code point", () => {
	for (const [platform, char, limit, long_posts] of [
		["x", "🙂", 140, false],
		["x", "x", 25_000, true],
		["linkedin", "🙂", 3_000, false],
		["instagram", "e\u0301", 2_200, false],
		["facebook", "🙂", 63_206, false],
	] as const) {
		const input = { platform, format: "text", media_count: 0, long_posts };
		const text = char.repeat(limit);
		assert.deepEqual(platformRefusals({ ...input, text }), []);
		assert.deepEqual(platformRefusals({ ...input, text: `${text}x` }), [
			"text_too_long",
		]);
	}
});

test("platform refusals are returned in text, hashtag, and image order", () => {
	assert.deepEqual(
		platformRefusals({
			platform: "instagram",
			format: "photo_set",
			text: `${"x".repeat(2_200)}${" #É_２".repeat(31)}`,
			media_count: 1,
			long_posts: true,
		}),
		["text_too_long", "too_many_hashtags", "too_few_images"],
	);
	assert.deepEqual(
		platformRefusals({
			platform: "x",
			format: "photo_set",
			text: "x".repeat(281),
			media_count: 5,
			long_posts: false,
		}),
		["text_too_long", "too_many_images"],
	);
});
