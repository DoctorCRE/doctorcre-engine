import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

const x = new URL("./x.ts", import.meta.url);
const linkedin = new URL("./linkedin.ts", import.meta.url);
const meta = new URL("./meta.ts", import.meta.url);
const mediaId = "1880000000000000001";
const replyId = "1870000000000000002";

test("X builds the drawn bodies, uploads base64 images and returns the tweet data ID", async () => {
	const { xAdapter, xPostBody } = await import(x.href);
	const text = "Here is the chart.";
	const plainText = "Field note: ask about the build-out allowance first.";
	const media = { media_ids: [mediaId] };
	const reply = { in_reply_to_tweet_id: replyId };
	assert.deepEqual(
		xPostBody({ text: plainText, media_ids: [], reply_to: null }),
		{ text: plainText },
	);
	assert.deepEqual(xPostBody({ text, media_ids: [mediaId], reply_to: null }), {
		text,
		media,
	});
	assert.deepEqual(xPostBody({ text, media_ids: [], reply_to: replyId }), {
		text,
		reply,
	});
	assert.deepEqual(
		xPostBody({ text, media_ids: [mediaId], reply_to: replyId }),
		{ text, media, reply },
	);

	const secondMediaId = "1880000000000000002";
	const postId = "1890000000000000001";
	const responses = [
		Response.json(
			{ data: { id: mediaId, media_key: `3_${mediaId}` } },
			{ status: 201 },
		),
		Response.json(
			{ data: { id: secondMediaId, media_key: `3_${secondMediaId}` } },
			{ status: 201 },
		),
		Response.json({ data: { id: postId, text } }, { status: 201 }),
	];
	const calls: Request[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		calls.push(new Request(input, init));
		const response = responses.shift();
		assert.ok(response, "Unexpected X request");
		return response;
	};
	const token = "example-x-token";
	const post = {
		platform_account_id: "1860000000000000001",
		token,
		text,
		format: "photo_set",
		x_reply_to: replyId,
	};
	const mediaToUpload = [
		{ content_type: "image/jpeg", bytes: Uint8Array.of(0, 255, 128, 3) },
		{ content_type: "image/jpeg", bytes: Uint8Array.of(78, 6, 201) },
	];
	const prepared = await xAdapter.prepare(
		{ ...post, media: mediaToUpload },
		fetcher,
	);
	assert.deepEqual(prepared.ids, [mediaId, secondMediaId]);
	const sent = await xAdapter.send(
		{ ...post, media_ids: prepared.ids },
		fetcher,
	);
	assert.equal(sent.platform_post_id, postId);
	assert.deepEqual(
		calls.map(({ method, url }) => [method, url]),
		[
			["POST", "https://api.x.com/2/media/upload"],
			["POST", "https://api.x.com/2/media/upload"],
			["POST", "https://api.x.com/2/tweets"],
		],
	);
	assert.deepEqual(
		await Promise.all(
			calls.map(async (request) => {
				assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
				return request.json();
			}),
		),
		[
			{ media: "AP+AAw==", media_category: "tweet_image" },
			{ media: "TgbJ", media_category: "tweet_image" },
			{ text, media: { media_ids: [mediaId, secondMediaId] }, reply },
		],
	);
});

test("Every adapter classifies HTTP refusals, network failures, timeouts and 5xx without leaking provider bodies or tokens", async (t) => {
	const { linkedinAdapter } = await import(linkedin.href);
	const { facebookAdapter, instagramAdapter } = await import(meta.href);
	const { xAdapter } = await import(x.href);
	const adapters = [
		{
			platform: "linkedin",
			adapter: linkedinAdapter,
			platform_account_id: "example-member-a",
			format: "text",
			media_ids: [],
		},
		{
			platform: "facebook",
			adapter: facebookAdapter,
			platform_account_id: "900000000000000",
			format: "text",
			media_ids: [],
		},
		{
			platform: "instagram",
			adapter: instagramAdapter,
			platform_account_id: "17900000000000000",
			format: "photo",
			media_ids: ["17900000000000001"],
		},
		{
			platform: "x",
			adapter: xAdapter,
			platform_account_id: "1860000000000000001",
			format: "text",
			media_ids: [],
		},
	];
	const token = "example-access-token-never-retained";
	const providerDetail = "example-unredacted-provider-detail";
	const consoleCalls = [
		"log",
		"info",
		"debug",
		"warn",
		"error",
		"dir",
		"trace",
	] as const;
	const logs = consoleCalls.map((method) =>
		t.mock.method(console, method, () => {}),
	);
	const cases = [
		{ name: "403", status: 403, expected: "refused" },
		{ name: "429", status: 429, expected: "refused" },
		{ name: "503", status: 503, expected: "unconfirmed" },
		{
			name: "network",
			error: new TypeError(token),
			expected: "unconfirmed",
		},
		{
			name: "timeout",
			error: new DOMException(token, "TimeoutError"),
			expected: "unconfirmed",
		},
	] as const;
	for (const { platform, adapter, ...post } of adapters) {
		for (const failure of cases) {
			const label = `${platform} ${failure.name}`;
			let requests = 0;
			const fetcher: typeof fetch = async () => {
				requests += 1;
				if ("error" in failure) throw failure.error;
				return Response.json(
					{ error: providerDetail, detail: token },
					{ status: failure.status },
				);
			};
			const result = await adapter.send(
				{
					...post,
					token,
					text: "Practice tour",
					x_reply_to: null,
				},
				fetcher,
			);
			assert.equal(requests, 1, label);
			assert.equal(result.kind, failure.expected, label);
			if (failure.expected === "refused") {
				assert.equal(
					result.reason,
					`${platform}_refused_${failure.status}`,
					label,
				);
			}
			const observed = inspect(result, { depth: null, showHidden: true });
			assert.equal(observed.includes(providerDetail), false, label);
			assert.equal(observed.includes(token), false, label);
		}
	}
	const output = inspect(
		logs.flatMap(({ mock }) => mock.calls.map(({ arguments: args }) => args)),
		{ depth: null, showHidden: true },
	);
	assert.equal(
		output.includes(providerDetail),
		false,
		"Provider body reached a console call",
	);
	assert.equal(
		output.includes(token),
		false,
		"Access token reached a console call",
	);
});
