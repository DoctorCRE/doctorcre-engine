import assert from "node:assert/strict";
import { test } from "node:test";

const meta = new URL("./meta.ts", import.meta.url);
const graph = "https://graph.facebook.com/v25.0";
const token = "example-page-token";
const pageId = "900000000000000";
const instagramId = "17900000000000000";
const photoIds = ["900000000000001", "900000000000002"];
const children = [
	"17900000000000001",
	"17900000000000002",
	"17900000000000003",
];
const photos = [
	"https://media.example.test/front.jpg?signature=example-front",
	"https://media.example.test/operatory.jpg?signature=example-operatory",
	"https://media.example.test/lab.jpg?signature=example-lab",
];
const reelUrl = "https://media.example.test/reel.mp4";

function graphFixture(responses: Response[]) {
	const calls: Request[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		calls.push(new Request(input, init));
		const response = responses.shift();
		assert.ok(response, "Unexpected Meta request");
		return response;
	};
	return { calls, fetcher };
}

async function graphBody(request: Request | undefined): Promise<unknown> {
	assert.ok(request);
	if (request.headers.get("content-type")?.includes("application/json")) {
		return request.json();
	}
	return Object.fromEntries(await request.formData());
}

test("Facebook builds the drawn feed body and publishes unpublished photos and a Reel through Graph v25.0", async () => {
	const { facebookAdapter, facebookFeedBody } = await import(meta.href);
	const message = "Two new practices in Harbor City";
	const attached_media = [
		{ media_fbid: photoIds[0] },
		{ media_fbid: photoIds[1] },
	];
	const feedBody = { message, attached_media };
	assert.deepEqual(facebookFeedBody({ message, media_fbids: [] }), { message });
	assert.deepEqual(
		facebookFeedBody({ message, media_fbids: photoIds }),
		feedBody,
	);

	const feedId = "900000000000000_900000000000003";
	const reelId = "900000000000004";
	const { calls, fetcher } = graphFixture([
		...photoIds.map((id) => Response.json({ id })),
		Response.json({ id: feedId }),
		Response.json({
			video_id: reelId,
			upload_url: `https://rupload.facebook.com/video-upload/v25.0/${reelId}`,
		}),
		Response.json({ success: true }),
		Response.json({ success: true }),
	]);
	const post = { platform_account_id: pageId, token, x_reply_to: null };
	const photoSet = {
		...post,
		format: "photo_set",
		text: message,
		media: photos
			.slice(0, 2)
			.map((url) => ({ url, content_type: "image/jpeg" })),
	};
	const preparedPhotos = await facebookAdapter.prepare(photoSet, fetcher);
	assert.deepEqual(preparedPhotos.ids, photoIds);
	const publishedPhotos = await facebookAdapter.send(
		{
			...post,
			text: message,
			format: "photo_set",
			media_ids: preparedPhotos.ids,
		},
		fetcher,
	);
	assert.equal(publishedPhotos.platform_post_id, feedId);

	const reel = {
		...post,
		format: "video",
		text: "Practice tour in 30 seconds",
		media: [{ url: reelUrl, content_type: "video/mp4" }],
	};
	const preparedReel = await facebookAdapter.prepare(reel, fetcher);
	assert.deepEqual(preparedReel.ids, [reelId]);
	const publishedReel = await facebookAdapter.send(
		{ ...post, text: reel.text, format: "video", media_ids: preparedReel.ids },
		fetcher,
	);
	assert.equal(publishedReel.platform_post_id, reelId);

	const page = `${graph}/${pageId}`;
	assert.deepEqual(
		calls.map(({ method, url }) => [method, url]),
		[
			["POST", `${page}/photos`],
			["POST", `${page}/photos`],
			["POST", `${page}/feed`],
			["POST", `${page}/video_reels`],
			["POST", `https://rupload.facebook.com/video-upload/v25.0/${reelId}`],
			["POST", `${page}/video_reels`],
		],
	);
	for (const [i, url] of photos.slice(0, 2).entries()) {
		const body = (await graphBody(calls[i])) as {
			url: string;
			published: boolean | string;
		};
		assert.equal(body.url, url);
		assert.equal(String(body.published), "false");
	}
	assert.deepEqual(await graphBody(calls[2]), feedBody);
	assert.deepEqual(await graphBody(calls[3]), { upload_phase: "start" });
	assert.equal(calls[4]?.headers.get("file_url"), reelUrl);
	assert.deepEqual(await graphBody(calls[5]), {
		upload_phase: "finish",
		video_id: reelId,
		video_state: "PUBLISHED",
		description: reel.text,
	});
});

test("Instagram builds the drawn containers, prepares children before the parent, reads status, and publishes the parent", async () => {
	const { instagramAdapter, instagramContainer } = await import(meta.href);
	const caption = "Front desk, operatory, lab";
	const carousel = {
		media_type: "CAROUSEL",
		children: "17900000000000001,17900000000000002,17900000000000003",
		caption,
	};
	const reelCaption = "Practice tour in 30 seconds";
	const cases = [
		[
			{
				kind: "photo",
				caption,
				video_url: null,
				image_url: photos[0],
				children: [],
			},
			{ image_url: photos[0], caption },
		],
		[
			{
				kind: "carousel_item",
				caption,
				video_url: null,
				image_url: photos[1],
				children: [],
			},
			{ image_url: photos[1], is_carousel_item: true },
		],
		[
			{ kind: "carousel", caption, video_url: null, image_url: null, children },
			carousel,
		],
		[
			{
				kind: "reel",
				caption: reelCaption,
				video_url: reelUrl,
				image_url: null,
				children: [],
			},
			{
				media_type: "REELS",
				video_url: reelUrl,
				caption: reelCaption,
				share_to_feed: true,
			},
		],
	] as const;
	for (const [input, expected] of cases) {
		assert.equal(
			JSON.stringify(instagramContainer(input)),
			JSON.stringify(expected),
			input.kind,
		);
	}

	const parent = "17900000000000004";
	const postId = "17900000000000005";
	const { calls, fetcher } = graphFixture([
		...children.map((id) => Response.json({ id })),
		Response.json({ id: parent }),
		Response.json({ status_code: "IN_PROGRESS" }),
		Response.json({ status_code: "FINISHED" }),
		Response.json({ id: postId }),
		Response.json({ status_code: "ERROR" }),
		Response.json({ status_code: "EXPIRED" }),
	]);
	const post = {
		platform_account_id: instagramId,
		token,
		format: "photo_set",
		text: caption,
		x_reply_to: null,
	};
	const prepared = await instagramAdapter.prepare(
		{
			...post,
			media: photos.map((url) => ({ url, content_type: "image/jpeg" })),
		},
		fetcher,
	);
	assert.deepEqual(prepared.ids, [parent]);
	const preparedPost = { ...post, media_ids: prepared.ids };
	for (const kind of ["waiting", "ready"]) {
		assert.deepEqual(await instagramAdapter.mediaReady(preparedPost, fetcher), {
			kind,
		});
	}
	const sent = await instagramAdapter.send(preparedPost, fetcher);
	assert.equal(sent.platform_post_id, postId);

	for (const id of ["17900000000000006", "17900000000000007"]) {
		assert.deepEqual(
			await instagramAdapter.mediaReady({ ...post, media_ids: [id] }, fetcher),
			{ kind: "refused", reason: "media_refused" },
		);
	}
	const account = `${graph}/${instagramId}`;
	assert.deepEqual(
		calls.map(({ method, url }) => [method, url]),
		[
			...Array.from({ length: 4 }, () => ["POST", `${account}/media`]),
			["GET", `${graph}/${parent}?fields=status_code`],
			["GET", `${graph}/${parent}?fields=status_code`],
			["POST", `${account}/media_publish`],
			["GET", `${graph}/17900000000000006?fields=status_code`],
			["GET", `${graph}/17900000000000007?fields=status_code`],
		],
	);
	for (const [i, url] of photos.entries()) {
		assert.deepEqual(await graphBody(calls[i]), {
			image_url: url,
			is_carousel_item: true,
		});
	}
	assert.deepEqual(await graphBody(calls[3]), carousel);
	assert.deepEqual(await graphBody(calls[6]), { creation_id: parent });
});
