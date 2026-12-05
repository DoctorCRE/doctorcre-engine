import assert from "node:assert/strict";
import { test } from "node:test";

const linkedin = new URL("./linkedin.ts", import.meta.url);
const token = "example-linkedin-token";
const platformAccountId = "example-member-a";
const author = "urn:li:person:example-member-a";
const images = ["urn:li:image:C4EXAMPLE001", "urn:li:image:C4EXAMPLE002"];
const document = "urn:li:document:D4EXAMPLE001";
const video = "urn:li:video:V4EXAMPLE001";

function postBody(commentary: string, content?: object) {
	return {
		author,
		commentary,
		visibility: "PUBLIC",
		distribution: {
			feedDistribution: "MAIN_FEED",
			targetEntities: [],
			thirdPartyDistributionChannels: [],
		},
		...(content === undefined ? {} : { content }),
		lifecycleState: "PUBLISHED",
		isReshareDisabledByAuthor: false,
	};
}

test("LinkedIn builds the five drawn post bodies, escapes commentary, and truncates document titles by code point", async () => {
	const { linkedinPostBody } = await import(linkedin.href);
	const first100 = `${"A".repeat(97)}🦷#🗺`;
	const cases = [
		{
			format: "text",
			text: String.raw`A\B | { } @ [ ] ( ) < > # * _ ~`,
			media_ids: [],
			expected: postBody(
				String.raw`A\\B \| \{ \} \@ \[ \] \( \) \< \> \# \* \_ \~`,
			),
		},
		{
			format: "photo",
			text: "Practice entrance",
			media_ids: [images[0]],
			expected: postBody("Practice entrance", { media: { id: images[0] } }),
		},
		{
			format: "photo_set",
			text: "Practice tour",
			media_ids: images,
			expected: postBody("Practice tour", {
				multiImage: { images: [{ id: images[0] }, { id: images[1] }] },
			}),
		},
		{
			format: "document",
			text: "Lease terms (2027) explained #dental\nSee the slides.",
			media_ids: [document],
			expected: postBody(
				"Lease terms \\(2027\\) explained \\#dental\nSee the slides.",
				{
					media: {
						title: "Lease terms (2027) explained #dental",
						id: document,
					},
				},
			),
		},
		{
			format: "document",
			text: `${first100}B\nSecond line`,
			media_ids: [document],
			expected: postBody(`${"A".repeat(97)}🦷\\#🗺B\nSecond line`, {
				media: { title: first100, id: document },
			}),
		},
		{
			format: "video",
			text: "A tour in motion",
			media_ids: [video],
			expected: postBody("A tour in motion", { media: { id: video } }),
		},
	];
	for (const { expected, ...input } of cases) {
		assert.equal(
			JSON.stringify(linkedinPostBody({ author, ...input })),
			JSON.stringify(expected),
			input.format,
		);
	}
});

test("LinkedIn uploads ordered images, document bytes and video parts, and publishes using the REST.li ID", async () => {
	const { linkedinAdapter } = await import(linkedin.href);
	const firstPhoto = [3, 9];
	const secondPhoto = [2, 8, 6];
	const pdf = [37, 80, 68, 70];
	const clip = [20, 21, 22, 23, 24];
	const rest = "https://api.linkedin.com/rest";
	const uploads = "https://www.linkedin.com/dms-uploads";
	const postId = "urn:li:share:7150000000000000001";
	const responses = [
		Response.json({
			value: { image: images[0], uploadUrl: `${uploads}/first-image` },
		}),
		new Response(null, { status: 201 }),
		Response.json({
			value: { image: images[1], uploadUrl: `${uploads}/second-image` },
		}),
		new Response(null, { status: 201 }),
		Response.json({ value: { document, uploadUrl: `${uploads}/document` } }),
		new Response(null, { status: 201 }),
		Response.json({
			value: {
				video,
				uploadToken: "example-upload-session",
				uploadInstructions: [
					{ firstByte: 0, lastByte: 1, uploadUrl: `${uploads}/video-first` },
					{ firstByte: 2, lastByte: 4, uploadUrl: `${uploads}/video-last` },
				],
			},
		}),
		new Response(null, { status: 200, headers: { etag: '"first-part"' } }),
		new Response(null, { status: 200, headers: { etag: '"last-part"' } }),
		new Response(null, { status: 200 }),
		new Response(null, { status: 201, headers: { "x-restli-id": postId } }),
	];
	const calls: Request[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		calls.push(new Request(input, init));
		const response = responses.shift();
		assert.ok(response, "Unexpected LinkedIn request");
		return response;
	};
	const post = {
		platform_account_id: platformAccountId,
		token,
		text: "Practice tour",
		x_reply_to: null,
	};
	const photoSet = {
		...post,
		format: "photo_set",
		media: [
			{ content_type: "image/jpeg", bytes: Uint8Array.from(firstPhoto) },
			{ content_type: "image/jpeg", bytes: Uint8Array.from(secondPhoto) },
		],
	};
	const prepared = await linkedinAdapter.prepare(photoSet, fetcher);
	assert.deepEqual(prepared.ids, images);
	const preparedDocument = await linkedinAdapter.prepare(
		{
			...post,
			format: "document",
			media: [{ content_type: "application/pdf", bytes: Uint8Array.from(pdf) }],
		},
		fetcher,
	);
	assert.deepEqual(preparedDocument.ids, [document]);
	const preparedVideo = await linkedinAdapter.prepare(
		{
			...post,
			format: "video",
			media: [{ content_type: "video/mp4", bytes: Uint8Array.from(clip) }],
		},
		fetcher,
	);
	assert.deepEqual(preparedVideo.ids, [video]);

	const sent = await linkedinAdapter.send(
		{ ...post, format: "photo_set", media_ids: prepared.ids },
		fetcher,
	);
	assert.equal(sent.platform_post_id, postId);
	assert.deepEqual(
		calls.map(({ method, url }) => [method, url]),
		[
			["POST", `${rest}/images?action=initializeUpload`],
			["PUT", `${uploads}/first-image`],
			["POST", `${rest}/images?action=initializeUpload`],
			["PUT", `${uploads}/second-image`],
			["POST", `${rest}/documents?action=initializeUpload`],
			["PUT", `${uploads}/document`],
			["POST", `${rest}/videos?action=initializeUpload`],
			["PUT", `${uploads}/video-first`],
			["PUT", `${uploads}/video-last`],
			["POST", `${rest}/videos?action=finalizeUpload`],
			["POST", `${rest}/posts`],
		],
	);
	for (const request of [calls[0], calls[2], calls[4]]) {
		assert.ok(request);
		assert.deepEqual(await request.json(), {
			initializeUploadRequest: { owner: author },
		});
	}
	const initializeVideo = calls[6];
	assert.ok(initializeVideo);
	const { initializeUploadRequest } = (await initializeVideo.json()) as {
		initializeUploadRequest: { owner: string; fileSizeBytes: number };
	};
	assert.equal(initializeUploadRequest.owner, author);
	assert.equal(initializeUploadRequest.fileSizeBytes, clip.length);
	const parts = [firstPhoto, secondPhoto, pdf, [20, 21], [22, 23, 24]];
	for (const [i, index] of [1, 3, 5, 7, 8].entries()) {
		const part = calls[index];
		assert.ok(part);
		assert.deepEqual(
			Array.from(new Uint8Array(await part.arrayBuffer())),
			parts[i],
		);
	}
	const finalize = calls[9];
	assert.ok(finalize);
	assert.deepEqual(await finalize.json(), {
		finalizeUploadRequest: {
			video,
			uploadToken: "example-upload-session",
			uploadedPartIds: ["first-part", "last-part"],
		},
	});
	const publish = calls[10];
	assert.ok(publish);
	assert.equal(publish.headers.get("authorization"), `Bearer ${token}`);
	assert.equal(publish.headers.get("linkedin-version"), "202609");
	assert.equal(publish.headers.get("x-restli-protocol-version"), "2.0.0");
	assert.deepEqual(
		await publish.json(),
		postBody("Practice tour", {
			multiImage: { images: [{ id: images[0] }, { id: images[1] }] },
		}),
	);
});
