import { z } from "zod";
import {
	attempt,
	bearer,
	jsonPost,
	type PlatformAdapter,
	type PostFormat,
	type PreparePost,
	platformRequest,
	providerId,
	readJson,
	requireValue,
	type StreamMedia,
} from "./adapter.ts";

const api = "https://api.linkedin.com/rest";
const version = "202609";
const uploadUrl = z.url({
	protocol: /^https$/,
	hostname: /^www\.linkedin\.com$/,
});
const assetUpload = z.object({
	value: z.object({
		image: providerId.optional(),
		document: providerId.optional(),
		uploadUrl,
	}),
});
const videoUpload = z.object({
	value: z.object({
		video: providerId,
		uploadToken: z.string(),
		uploadInstructions: z
			.array(
				z.object({
					firstByte: z.int().nonnegative(),
					lastByte: z.int().nonnegative(),
					uploadUrl,
				}),
			)
			.min(1),
	}),
});

function linkedinContent(
	format: PostFormat,
	text: string,
	media_ids: readonly string[],
) {
	switch (format) {
		case "text":
			return undefined;
		case "photo":
		case "video":
			return { media: { id: requireValue(media_ids[0]) } };
		case "photo_set":
			return { multiImage: { images: media_ids.map((id) => ({ id })) } };
		case "document": {
			const firstLine = text.split(/\r\n?|\n/, 1)[0] ?? "";
			const title = Array.from(firstLine).slice(0, 100).join("");
			return { media: { title, id: requireValue(media_ids[0]) } };
		}
	}
}

export function linkedinPostBody({
	author,
	text,
	format,
	media_ids,
}: {
	author: string;
	text: string;
	format: PostFormat;
	media_ids: readonly string[];
}) {
	const content = linkedinContent(format, text, media_ids);
	return {
		author,
		commentary: text.replace(/[\\|{}@[\]()<>#*_~]/g, "\\$&"),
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

function personAuthor(post: { platform_account_id: string }) {
	return `urn:li:person:${post.platform_account_id}`;
}

function linkedinPost(token: string, body: object) {
	return jsonPost(body, {
		...bearer(token),
		"LinkedIn-Version": version,
		"X-Restli-Protocol-Version": "2.0.0",
	});
}

function putStream(
	body: ReadableStream,
	length: number,
	headers: Record<string, string>,
) {
	return {
		method: "PUT",
		headers: { ...headers, "Content-Length": String(length) },
		// Workers derive the wire length from the stream, even with the header set.
		body: body.pipeThrough(new FixedLengthStream(length)),
	};
}

async function uploadAsset(
	kind: "image" | "document",
	media: StreamMedia,
	post: PreparePost<StreamMedia, PostFormat>,
	fetcher: typeof fetch,
) {
	const response = await platformRequest(
		"linkedin",
		fetcher,
		`${api}/${kind}s?action=initializeUpload`,
		linkedinPost(post.token, {
			initializeUploadRequest: { owner: personAuthor(post) },
		}),
	);
	const { value } = await readJson(response, assetUpload);
	const id = requireValue(value[kind]);
	const { body, size } = await media.open();
	await platformRequest(
		"linkedin",
		fetcher,
		value.uploadUrl,
		putStream(body, size, {
			...bearer(post.token),
			"Content-Type": media.content_type,
		}),
	);
	return id;
}

async function uploadVideo(
	media: StreamMedia,
	post: PreparePost<StreamMedia, PostFormat>,
	fetcher: typeof fetch,
) {
	const response = await platformRequest(
		"linkedin",
		fetcher,
		`${api}/videos?action=initializeUpload`,
		linkedinPost(post.token, {
			initializeUploadRequest: {
				owner: personAuthor(post),
				fileSizeBytes: await media.getSize(),
				uploadCaptions: false,
				uploadThumbnail: false,
			},
		}),
	);
	const {
		value: { video, uploadToken, uploadInstructions },
	} = await readJson(response, videoUpload);
	const uploadedPartIds: string[] = [];
	for (const part of uploadInstructions) {
		const length = part.lastByte - part.firstByte + 1;
		const { body } = await media.open({ offset: part.firstByte, length });
		const uploaded = await platformRequest(
			"linkedin",
			fetcher,
			part.uploadUrl,
			putStream(body, length, {
				"Content-Type": "application/octet-stream",
			}),
		);
		const etag = uploaded.headers.get("etag")?.replace(/^"(.*)"$/, "$1");
		uploadedPartIds.push(requireValue(providerId.safeParse(etag).data));
	}
	await platformRequest(
		"linkedin",
		fetcher,
		`${api}/videos?action=finalizeUpload`,
		linkedinPost(post.token, {
			finalizeUploadRequest: { video, uploadToken, uploadedPartIds },
		}),
	);
	return video;
}

export const linkedinAdapter: PlatformAdapter<StreamMedia, PostFormat> = {
	prepare(post, fetcher) {
		return attempt(async () => {
			const ids: string[] = [];
			if (post.format === "video") {
				ids.push(await uploadVideo(requireValue(post.media[0]), post, fetcher));
			} else if (post.format !== "text") {
				const kind = post.format === "document" ? "document" : "image";
				for (const media of post.media) {
					ids.push(await uploadAsset(kind, media, post, fetcher));
				}
			}
			return { kind: "prepared", ids };
		});
	},
	send(post, fetcher) {
		return attempt(async () => {
			const body = linkedinPostBody({ ...post, author: personAuthor(post) });
			const response = await platformRequest(
				"linkedin",
				fetcher,
				`${api}/posts`,
				linkedinPost(post.token, body),
			);
			const id = providerId.safeParse(response.headers.get("x-restli-id"));
			return { kind: "published", platform_post_id: requireValue(id.data) };
		});
	},
};
